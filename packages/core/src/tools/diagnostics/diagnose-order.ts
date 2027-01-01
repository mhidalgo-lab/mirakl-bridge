// SPDX-License-Identifier: Apache-2.0
// Explains what an order is waiting for, from what Mirakl returned and nothing else (L-013): one row per check with
// pass, attention, fail, unknown or info. A check that could not be made says unknown, never a guess.
import { z } from 'zod';
import type { ToolContext } from '../../context.ts';
import {
  arr,
  FINAL_STATES,
  type OrderLineRow,
  obj,
  orderLineRows,
  orderRow,
  type ShipmentRow,
  STATE_MEANING,
  shipmentRow,
  str,
} from '../../mirakl/normalize.ts';
import { cancellationRows, refundRows, safeReasonCode } from '../../mirakl/order-details.ts';
import { shapeResult } from '../../output/result.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  commercialIdArg,
  connectionArg,
  orderIdArg,
  resolveConnection,
  shopAllowlist,
  where,
} from '../common.ts';
import { checkTarget, fetchOrders, fetchShipments } from '../orders/fetch.ts';
import { diagnoseOrderOutput } from '../output-schemas.ts';
import { DUE_SOON_HOURS } from '../reports/orders-at-risk.ts';

export type CheckStatus = 'pass' | 'attention' | 'fail' | 'unknown' | 'info';

export interface CheckRow {
  readonly order_id: string;
  readonly check: string;
  readonly status: CheckStatus;
  readonly detail: string;
}

const input = z.object({
  connection: connectionArg,
  order_id: orderIdArg,
  commercial_id: commercialIdArg,
});

const CODE_RE = /^[A-Z][A-Z0-9_]{0,59}$/;
const safeCode = (v: string | undefined): string | undefined =>
  v !== undefined && CODE_RE.test(v) ? v : undefined;
const SHIPPED_LINE_STATES = new Set(['SHIPPED', 'TO_COLLECT', 'RECEIVED', 'CLOSED']);

const MAX_CODES = 5;
/** Reason codes joined for a message: the first few, then a count. Each code already passed `safeReasonCode`. */
export function joinCodes(codes: readonly string[]): string {
  if (codes.length <= MAX_CODES) return codes.join(', ');
  return `${codes.slice(0, MAX_CODES).join(', ')} and ${codes.length - MAX_CODES} more`;
}

function hoursSince(iso: string | undefined, now: number): number | undefined {
  if (iso === undefined) return undefined;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? undefined : Math.floor((now - t) / 3_600_000);
}

/** The checks for one order. Exported for tests. */
export function checkOrder(
  order: unknown,
  shipments: readonly ShipmentRow[] | undefined,
  now: number,
): CheckRow[] {
  const o = orderRow(order);
  const id = o.order_id ?? '(no id)';
  const lines: OrderLineRow[] = orderLineRows(order);
  const state = safeCode(o.state);
  const rows: CheckRow[] = [];
  const add = (check: string, status: CheckStatus, detail: string) =>
    rows.push({ order_id: id, check, status, detail });

  add(
    'state',
    'info',
    state === undefined
      ? 'The order has no recognisable state.'
      : `${state}: ${STATE_MEANING[state] ?? 'a state this server does not describe'}.`,
  );

  // Acceptance by the seller.
  if (state === 'WAITING_ACCEPTANCE') {
    const h = hoursSince(o.created, now);
    add(
      'acceptance',
      'attention',
      `Waiting for the seller to accept or refuse${h === undefined ? '' : ` for ${h} hour(s) since creation`}. Orders not accepted in time are refused automatically.`,
    );
  } else if (state === 'REFUSED') {
    const reason = safeCode(o.state_reason);
    add(
      'acceptance',
      'fail',
      `The seller refused the order, or did not accept it in time${reason === undefined ? '' : ` (reason code ${reason})`}.`,
    );
  } else if (state === 'STAGING') {
    add(
      'acceptance',
      'attention',
      'Not yet sent to the seller: the order is held in staging until it is validated (fraud check or operator validation).',
    );
  } else if (state !== undefined) {
    add('acceptance', 'pass', 'The order is past seller acceptance.');
  }

  // Customer payment.
  if (state === 'WAITING_DEBIT' || state === 'WAITING_DEBIT_PAYMENT') {
    add(
      'payment',
      'attention',
      'The seller accepted; the operator system must request and confirm the customer payment (debit) before the seller can ship. If this lasts, check the payment integration that confirms debits.',
    );
  } else if (o.customer_debited !== undefined) {
    add('payment', 'pass', 'The customer was debited.');
  } else if (
    state === 'CANCELED' ||
    state === 'REFUSED' ||
    state === 'STAGING' ||
    state === 'WAITING_ACCEPTANCE'
  ) {
    add('payment', 'info', 'No debit expected in this state.');
  } else {
    add('payment', 'unknown', 'Mirakl did not report a customer debit date for this order.');
  }

  // Shipping deadline.
  if (state === 'SHIPPING') {
    const deadline = o.shipping_deadline === undefined ? Number.NaN : Date.parse(o.shipping_deadline);
    if (Number.isNaN(deadline))
      add(
        'shipping deadline',
        'unknown',
        'Waiting for the seller to ship; Mirakl did not report a shipping deadline.',
      );
    else if (deadline < now)
      add(
        'shipping deadline',
        'fail',
        `The shipping deadline passed ${Math.floor((now - deadline) / 3_600_000)} hour(s) ago and the order is not shipped.`,
      );
    else
      add(
        'shipping deadline',
        // The same line as DUE_SOON in report_orders_at_risk, so the two tools agree on an order.
        deadline - now <= DUE_SOON_HOURS * 3_600_000 ? 'attention' : 'pass',
        `Waiting for the seller to ship; ${Math.floor((deadline - now) / 3_600_000)} hour(s) left before the deadline.`,
      );
  }

  // Incidents. Who must act (L-103): the shop answers or resolves; the operator steps in only to arbitrate.
  const incidentLines = lines.filter((l) => l.state === 'INCIDENT_OPEN');
  if (incidentLines.length > 0 || o.has_incident === true) {
    const reasons = [
      ...new Set(
        incidentLines.map((l) => safeReasonCode(l.state_reason)).filter((x): x is string => x !== undefined),
      ),
    ];
    add(
      'incidents',
      'fail',
      `${incidentLines.length > 0 ? `${incidentLines.length} line(s) have` : 'The order has'} an open incident${reasons.length > 0 ? ` (reason code ${joinCodes(reasons)})` : ''}. The shop must resolve it (answer the customer, refund or replace); if shop and customer cannot agree, the operator arbitrates. Mirakl does not report whether the shop has seen it.`,
    );
  } else add('incidents', 'pass', 'No open incident.');

  // Refunds and cancellations, as facts.
  const refunds = refundRows(order);
  const cancels = cancellationRows(order);
  if (refunds.length + cancels.length > 0) {
    const sum = (xs: Array<number | undefined>) => xs.reduce<number>((n, x) => n + (x ?? 0), 0);
    const currency = safeReasonCode(o.currency);
    // The refund state values are not a closed list in the public documentation: totals are given per state, never
    // as one sum that would mix refunds already paid with refunds still waiting or refused.
    const refundTotals = (xs: typeof refunds, unit: string): string => {
      const byState = new Map<string, number>();
      for (const r of xs) {
        const k = safeReasonCode(r.state) ?? 'unknown state';
        byState.set(k, (byState.get(k) ?? 0) + (r.amount ?? 0) + (r.shipping_amount ?? 0));
      }
      return joinCodes([...byState].map(([k, v]) => `${k} ${v}${unit}`));
    };
    const refundReasons = [
      ...new Set(
        refunds.map((r) => safeReasonCode(r.reason_code)).filter((x): x is string => x !== undefined),
      ),
    ];
    const cancelReasons = [
      ...new Set(
        cancels.map((r) => safeReasonCode(r.reason_code)).filter((x): x is string => x !== undefined),
      ),
    ];
    add(
      'refunds and cancellations',
      'info',
      `${refunds.length} refund(s)${refunds.length > 0 ? ` by state: ${refundTotals(refunds, currency === undefined ? '' : ` ${currency}`)}` : ''}${refundReasons.length > 0 ? ` (reason ${joinCodes(refundReasons)})` : ''} and ${cancels.length} cancellation(s)${cancels.length > 0 ? ` totalling ${sum(cancels.map((c) => c.amount))}${currency === undefined ? '' : ` ${currency}`}` : ''}${cancelReasons.length > 0 ? ` (reason ${joinCodes(cancelReasons)})` : ''} recorded on the lines.`,
    );
  }

  // Lines whose state differs from the order's.
  const lineStates = [
    ...new Set(lines.map((l) => safeCode(l.state)).filter((s): s is string => s !== undefined)),
  ];
  if (lineStates.length > 1 || (lineStates.length === 1 && lineStates[0] !== state))
    add(
      'line states',
      'info',
      `Lines are in different states: ${lineStates.join(', ')}. The order state follows the least advanced line.`,
    );

  // Shipments against shipped lines.
  const shippedLines = lines.filter((l) => l.state !== undefined && SHIPPED_LINE_STATES.has(l.state)).length;
  if (shipments === undefined) {
    if (shippedLines > 0)
      add('shipments', 'unknown', 'Shipments could not be read on this instance or with this credential.');
  } else {
    const own = shipments.filter((s) => s.order_id === o.order_id);
    const untracked = own.filter((s) => s.tracking_number === undefined && s.state !== 'CANCELED').length;
    if (shippedLines > 0 && own.length === 0)
      add(
        'shipments',
        'attention',
        `${shippedLines} line(s) are shipped but no shipment record was found (the seller may have shipped without the shipments API).`,
      );
    else if (untracked > 0)
      add('shipments', 'attention', `${untracked} shipment(s) have no tracking number.`);
    else if (own.length > 0) add('shipments', 'pass', `${own.length} shipment(s), all with tracking.`);
  }
  if (state !== undefined && FINAL_STATES.has(state))
    add('outcome', 'info', 'The order is in a final state: nothing more is expected to happen.');
  return rows;
}

export const diagnoseOrder: ToolDefinition = defineTool({
  name: 'diagnose_order',
  title: 'Explain why an order is stuck',
  description:
    'Explain what an order is waiting for and what is wrong with it: seller acceptance, customer debit, shipping deadline, open incidents, refunds, line states that disagree, shipped lines without shipments or tracking. Takes an order_id or a commercial_id (all seller orders of a purchase). Returns one row per check: pass, attention, fail, unknown or info. Use get_order for the raw lines and amounts. Not paged.',
  kind: 'read',
  group: 'diagnostics',
  shopScope: 'check',
  roles: ['operator', 'seller'],
  cost: 2,
  inputSchema: input,
  outputSchema: diagnoseOrderOutput,
  async handler(args, ctx: ToolContext) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    checkTarget(conn, args);
    const orders = await fetchOrders(ctx, conn, args);
    const ids = orders.map((o) => str(obj(o)['order_id'])).filter((x): x is string => x !== undefined);
    const read = await fetchShipments(ctx, conn, ids);
    const shipments = read.unavailable ? undefined : read.shipments.map(shipmentRow);
    const now = ctx.clock.now();
    const checks = orders.flatMap((o) => checkOrder(o, shipments, now));
    const count = (s: CheckStatus) => checks.filter((c) => c.status === s).length;
    const notes: string[] = [];
    if (read.more)
      notes.push('Only the first 100 shipments were read; the shipments check may be incomplete.');
    if (shopAllowlist(conn) !== undefined && args.commercial_id !== undefined)
      notes.push('Only the seller orders of the shops this grant allows are checked.');
    if (arr(orders).length > 1)
      notes.push(`The purchase has ${orders.length} seller orders; each is checked on its own.`);
    return shapeResult(ctx, {
      summary: `Checked ${orders.length} order(s) on ${where(conn)}: ${count('fail')} failed, ${count('attention')} need attention, ${count('unknown')} unknown.`,
      notes,
      blocks: [
        {
          source: 'order checks',
          rows: checks,
          columns: ['order_id', 'check', 'status', 'detail'],
          format: 'table',
        },
      ],
      structured: {
        connection: conn.name,
        checks,
        counts: {
          fail: count('fail'),
          attention: count('attention'),
          unknown: count('unknown'),
          pass: count('pass'),
        },
      },
    });
  },
});
