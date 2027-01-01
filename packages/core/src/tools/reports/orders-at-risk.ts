// SPDX-License-Identifier: Apache-2.0
// Composite report: orders close to or past their deadlines, grouped by shop and reason (P6-12). It reads orders (OR11)
// four ways and forwards only counts, our reason codes and the rows' own ids and dates. Shop names and order ids are
// upstream strings: they appear inside enveloped blocks only. Which reasons exist, and who must act on each (L-103),
// are ours.
import { z } from 'zod';
import type { ToolContext } from '../../context.ts';
import { type CallResult, callMirakl } from '../../mirakl/client.ts';
import type { Connection } from '../../mirakl/connection.ts';
import { arr, num, ORDER_STATES, obj, orderRow } from '../../mirakl/normalize.ts';
import { ORDERS } from '../../mirakl/operations.ts';
import { type Read, readAhead } from '../../mirakl/read-ahead.ts';
import { shapeResult } from '../../output/result.ts';
import { bindingHash, decodeCursor, encodeCursor } from '../../paging.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  connectionArg,
  cursorArg,
  formatArg,
  grantedRowsNote,
  keepGrantedRows,
  limitArg,
  mayRead,
  narrowShops,
  operatorOnly,
  PAGE_SHIFT_NOTE,
  resolveConnection,
  shopIdsArg,
  where,
} from '../common.ts';
import { reportOrdersAtRiskOutput } from '../output-schemas.ts';
import {
  type CoverageRow,
  type CoverageStatus,
  coverageGapNote,
  degradedOutcome,
  nothingRead,
} from './read-part.ts';

const HOUR_MS = 3_600_000;
/** Hours since creation after which an order still waiting for acceptance is reported. Acceptance delays are configured per marketplace. */
export const ACCEPTANCE_LONG_HOURS = 48;
/** Hours since creation after which an order still waiting for the customer debit is reported. */
export const DEBIT_PENDING_LONG_HOURS = 48;
/** An order whose shipping deadline falls within this many hours is "due soon". */
export const DUE_SOON_HOURS = 24;
/** Orders in these states are finished: an incident on them is not "at risk" any more. */
const TERMINAL_STATES: ReadonlySet<string> = new Set(['CLOSED', 'REFUSED', 'CANCELED']);
const LIVE_STATES: readonly string[] = ORDER_STATES.filter((s) => !TERMINAL_STATES.has(s));
/** One page of OR11 is read per reason, oldest orders first; a longer SHIPPING list also has its last page read. */
const READ_MAX = 100;

export type Reason =
  | 'LATE_SHIPPING'
  | 'DUE_SOON'
  | 'WAITING_ACCEPTANCE_LONG'
  | 'INCIDENT_OPEN'
  | 'DEBIT_PENDING_LONG';
export const REASONS: readonly Reason[] = [
  'LATE_SHIPPING',
  'DUE_SOON',
  'INCIDENT_OPEN',
  'WAITING_ACCEPTANCE_LONG',
  'DEBIT_PENDING_LONG',
];

/** Who must act (L-103): the shop for its own deadlines and incidents, the operator for the payment confirmation. */
const WHO: Readonly<Record<Reason, 'SHOP' | 'OPERATOR'>> = {
  LATE_SHIPPING: 'SHOP',
  DUE_SOON: 'SHOP',
  INCIDENT_OPEN: 'SHOP',
  WAITING_ACCEPTANCE_LONG: 'SHOP',
  DEBIT_PENDING_LONG: 'OPERATOR',
};

const CODE_RE = /^[A-Z][A-Z0-9_]{0,39}$/;
const safeCode = (v: string | undefined): string | undefined =>
  v !== undefined && CODE_RE.test(v) ? v : undefined;

interface Part {
  readonly part: string;
  /** The one reason this part yields; shipping yields two. */
  readonly reason?: Reason;
  readonly query: (now: number) => Record<string, string | boolean | number | readonly string[] | undefined>;
}

const before = (now: number, hours: number): string => new Date(now - hours * HOUR_MS).toISOString();

const PARTS: readonly Part[] = [
  { part: 'shipping deadlines', query: () => ({ order_state_codes: ['SHIPPING'] }) },
  {
    part: 'acceptance',
    reason: 'WAITING_ACCEPTANCE_LONG',
    query: (now) => ({
      order_state_codes: ['WAITING_ACCEPTANCE'],
      end_date: before(now, ACCEPTANCE_LONG_HOURS),
    }),
  },
  {
    part: 'open incidents',
    reason: 'INCIDENT_OPEN',
    query: () => ({ has_incident: true, order_state_codes: LIVE_STATES }),
  },
  {
    part: 'debit payment',
    reason: 'DEBIT_PENDING_LONG',
    query: (now) => ({
      order_state_codes: ['WAITING_DEBIT', 'WAITING_DEBIT_PAYMENT'],
      end_date: before(now, DEBIT_PENDING_LONG_HOURS),
    }),
  },
];

interface RiskRow {
  order_id: string | undefined;
  shop_id: number | undefined;
  shop_name: string | undefined;
  state: string | undefined;
  reason: Reason;
  deadline: string | undefined;
  hours: number | undefined;
  who_must_act: 'SHOP' | 'OPERATOR';
}

const hoursBetween = (a: number, b: number): number => Math.floor((a - b) / HOUR_MS);

/** The rows one part of the question yields. Exported for tests. */
export function classify(part: string, orders: readonly unknown[], now: number): RiskRow[] {
  const rows: RiskRow[] = [];
  for (const o of orders) {
    const r = orderRow(o);
    // Defence in depth for the incident part: the filter is also sent to Mirakl, but a finished order is never at risk.
    if (part === 'open incidents' && r.state !== undefined && TERMINAL_STATES.has(r.state)) continue;
    const base = {
      order_id: r.order_id,
      shop_id: r.shop_id,
      shop_name: r.shop_name,
      state: safeCode(r.state),
    };
    const created = r.created === undefined ? Number.NaN : Date.parse(r.created);
    if (part === 'shipping deadlines') {
      const deadline = r.shipping_deadline === undefined ? Number.NaN : Date.parse(r.shipping_deadline);
      if (Number.isNaN(deadline)) continue;
      if (deadline < now)
        rows.push({
          ...base,
          reason: 'LATE_SHIPPING',
          deadline: r.shipping_deadline,
          hours: hoursBetween(now, deadline),
          who_must_act: WHO.LATE_SHIPPING,
        });
      else if (deadline - now <= DUE_SOON_HOURS * HOUR_MS)
        rows.push({
          ...base,
          reason: 'DUE_SOON',
          deadline: r.shipping_deadline,
          hours: hoursBetween(deadline, now),
          who_must_act: WHO.DUE_SOON,
        });
    } else if (part === 'acceptance') {
      rows.push({
        ...base,
        reason: 'WAITING_ACCEPTANCE_LONG',
        deadline: undefined,
        hours: Number.isNaN(created) ? undefined : hoursBetween(now, created),
        who_must_act: WHO.WAITING_ACCEPTANCE_LONG,
      });
    } else if (part === 'debit payment') {
      rows.push({
        ...base,
        reason: 'DEBIT_PENDING_LONG',
        deadline: undefined,
        hours: Number.isNaN(created) ? undefined : hoursBetween(now, created),
        who_must_act: WHO.DEBIT_PENDING_LONG,
      });
    } else {
      rows.push({
        ...base,
        reason: 'INCIDENT_OPEN',
        deadline: undefined,
        hours: undefined,
        who_must_act: WHO.INCIDENT_OPEN,
      });
    }
  }
  return rows;
}

const input = z.object({
  connection: connectionArg,
  shop_ids: shopIdsArg.describe('Only these shops. Operator only. Default: every shop.'),
  limit: limitArg(100, 20),
  cursor: cursorArg,
  format: formatArg,
});

const readOrders = (
  ctx: ToolContext,
  conn: Connection,
  p: Part,
  shopIds: readonly number[] | undefined,
  now: number,
  offset = 0,
) => callMirakl(ctx, conn, ORDERS, { query: { ...p.query(now), shop_ids: shopIds, max: READ_MAX, offset } });

async function readPart(
  ctx: ToolContext,
  conn: Connection,
  read: Read<CallResult<unknown>>,
): Promise<
  | { orders: unknown[]; total: number | undefined; dropped: number }
  | { status: CoverageStatus; detail: string }
> {
  if (!ctx.budget.canSpend(1))
    return { status: 'skipped (budget)', detail: 'The call budget was spent before this part.' };
  try {
    const { data } = await read();
    const body = obj(data);
    // Defence in depth for a shop allowlist: orders whose shop is missing or not granted are dropped (fail closed).
    const granted = keepGrantedRows(conn, arr(body['orders']), (o) => orderRow(o).shop_id);
    return { orders: granted.rows, total: num(body['total_count']), dropped: granted.dropped };
  } catch (error) {
    const d = degradedOutcome(error);
    if (d === undefined) throw error;
    return d;
  }
}

export const reportOrdersAtRisk: ToolDefinition = defineTool({
  name: 'report_orders_at_risk',
  title: 'Report: orders at risk',
  description: `Report the at-risk list by reason code, each with who must act: LATE_SHIPPING, DUE_SOON (within ${DUE_SOON_HOURS}h), INCIDENT_OPEN, DEBIT_PENDING_LONG, and a long-wait code (over ${ACCEPTANCE_LONG_HOURS}h). Operator: marketplace-wide or shop_ids; seller: its own. Counts come from Mirakl totals; a coverage table says what was read. Use diagnose_order for one order. Paged: pass nextCursor back as cursor. Cold call: up to ${PARTS.length + 1} Mirakl requests.`,
  kind: 'read',
  group: 'reports',
  shopScope: 'filter',
  roles: ['operator', 'seller'],
  // One page per part, and the newest page of a long SHIPPING list.
  cost: PARTS.length + 1,
  reads: ['search_orders'],
  inputSchema: input,
  outputSchema: reportOrdersAtRiskOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    operatorOnly(conn, args, ['shop_ids']);
    const shopIds = narrowShops(conn, args.shop_ids);
    const { cursor, format, limit, ...question } = args;
    const binding = bindingHash({ tool: 'report_orders_at_risk', connection: conn.name, ...question, limit });
    const offset = cursor === undefined ? 0 : Number(decodeCursor(cursor, binding).page);
    const now = ctx.clock.now();
    const coverage: CoverageRow[] = [];
    const counts = new Map<Reason, { count: number; exact: boolean }>();
    const all: RiskRow[] = [];
    let droppedRows = 0;
    /** The SHIPPING part when it has more orders than one page: where its coverage row is, and what was read. */
    let longShipping: { row: number; part: Part; orders: unknown[]; total: number } | undefined;

    const held = mayRead(ctx, 'search_orders');
    const reads = PARTS.map((p) => () => readOrders(ctx, conn, p, shopIds, now));
    const ahead = held ? await readAhead(ctx, conn, reads) : reads;

    for (const [i, p] of PARTS.entries()) {
      if (!held) {
        coverage.push({
          part: p.part,
          tool: 'search_orders',
          status: 'not granted',
          detail: 'The caller does not hold search_orders.',
        });
        continue;
      }
      const read = await readPart(ctx, conn, ahead[i] as Read<CallResult<unknown>>);
      if ('status' in read) {
        coverage.push({ part: p.part, tool: 'search_orders', status: read.status, detail: read.detail });
        continue;
      }
      droppedRows += read.dropped;
      const rows = classify(p.part, read.orders, now);
      all.push(...rows);
      const dropped = read.orders.length - rows.length;
      const total = read.total ?? read.orders.length;
      const partial = total > read.orders.length;
      // Rows left out by our own filter (terminal incidents Mirakl returned anyway) are not orders at risk. Their
      // number is subtracted from the total; when more orders exist than were read, the rest is unknown: not exact.
      const incidentsDropped = p.part === 'open incidents' && dropped > 0;
      if (p.part === 'shipping deadlines') {
        for (const reason of ['LATE_SHIPPING', 'DUE_SOON'] as const)
          counts.set(reason, { count: rows.filter((r) => r.reason === reason).length, exact: !partial });
        if (total > READ_MAX) longShipping = { row: coverage.length, part: p, orders: read.orders, total };
      } else {
        if (p.reason !== undefined)
          counts.set(p.reason, {
            count: incidentsDropped ? (partial ? total - dropped : rows.length) : total,
            exact: !(incidentsDropped && partial),
          });
      }
      coverage.push({
        part: p.part,
        tool: 'search_orders',
        status: partial ? 'partial' : 'read',
        detail: partial
          ? `Read ${read.orders.length} of ${total} order(s) in scope.`
          : `Read ${read.orders.length} order(s).`,
      });
    }

    // Mirakl lists the oldest orders first, so behind a backlog of late orders the ones due soon are never on the first
    // page: the last page is read as well, after every other part had its request.
    if (longShipping !== undefined) {
      const { row, part, orders, total } = longShipping;
      const tail = await readPart(ctx, conn, () =>
        readOrders(ctx, conn, part, shopIds, now, Math.max(READ_MAX, total - READ_MAX)),
      );
      if ('status' in tail)
        coverage[row] = {
          ...(coverage[row] as CoverageRow),
          detail: `Read the oldest ${orders.length} of ${total} order(s) in scope; the newest were not read (${tail.status}).`,
        };
      else {
        droppedRows += tail.dropped;
        const seen = new Set(orders.map((o) => orderRow(o).order_id));
        const newest = tail.orders.filter((o) => !seen.has(orderRow(o).order_id));
        all.push(...classify(part.part, newest, now));
        const read = orders.length + newest.length;
        const partial = total > read;
        for (const reason of ['LATE_SHIPPING', 'DUE_SOON'] as const)
          counts.set(reason, { count: all.filter((r) => r.reason === reason).length, exact: !partial });
        coverage[row] = {
          ...(coverage[row] as CoverageRow),
          status: partial ? 'partial' : 'read',
          detail: partial
            ? `Read the oldest ${orders.length} and the newest ${newest.length} of ${total} order(s) in scope.`
            : `Read ${read} order(s).`,
        };
      }
    }

    const rank = (r: RiskRow) => REASONS.indexOf(r.reason);
    all.sort((a, b) => rank(a) - rank(b) || (b.hours ?? 0) - (a.hours ?? 0));
    const page = all.slice(offset, offset + limit);
    const next = offset + page.length;
    const nextCursor = next < all.length && page.length > 0 ? encodeCursor(next, limit, binding) : undefined;

    const byShop = new Map<
      string,
      { shop_id: number | undefined; shop_name: string | undefined; reason: Reason; orders: number }
    >();
    for (const r of all) {
      const k = `${r.shop_id ?? ''}|${r.reason}`;
      const g = byShop.get(k);
      if (g) g.orders++;
      else byShop.set(k, { shop_id: r.shop_id, shop_name: r.shop_name, reason: r.reason, orders: 1 });
    }
    const groups = [...byShop.values()].sort((a, b) => b.orders - a.orders);
    const countRows = REASONS.filter((r) => counts.has(r)).map((reason) => ({
      reason,
      orders: counts.get(reason)?.count,
      exact: counts.get(reason)?.exact,
      who_must_act: WHO[reason],
    }));

    const readParts = coverage.filter((c) => c.status === 'read' || c.status === 'partial');
    const lowerBound =
      coverage.length > readParts.length ||
      coverage.some((c) => c.status === 'partial') ||
      [...counts.values()].some((c) => !c.exact);
    // Distinct orders: one order can be late and have an incident, and is one order.
    const distinct = new Set(all.map((r, i) => r.order_id ?? `#${i}`)).size;

    const notes: string[] = [
      `Thresholds: shipping due soon within ${DUE_SOON_HOURS}h of the deadline; acceptance and debit waiting over ${ACCEPTANCE_LONG_HOURS}h since creation. The acceptance deadline is not an order field and acceptance delays are configured per marketplace, so waiting time is measured from creation.`,
    ];
    const gapNote = coverageGapNote(coverage);
    if (gapNote !== undefined) notes.push(gapNote);
    if (droppedRows > 0) notes.push(grantedRowsNote(droppedRows));
    if (countRows.some((c) => c.exact === false))
      notes.push(
        'Counts with exact false are lower bounds: only part of the orders in scope was read (see coverage). Narrow with shop_ids.',
      );
    if (counts.get('DUE_SOON')?.exact === false)
      notes.push(
        'More orders may be due soon than counted: a DUE_SOON of 0 here does not mean that none is. Check with search_orders (states SHIPPING, a recent created_from) and its shipping_deadline.',
      );
    notes.push(
      'The headline number counts distinct orders among the rows read; an order with two reasons appears once there and under each reason in the counts.',
    );
    if (cursor !== undefined) notes.push(PAGE_SHIFT_NOTE);
    if (all.length === 0 && gapNote === undefined) notes.push('No order is at risk on these rules.');

    const text = countRows
      .map((c) => `${c.reason} ${c.exact === false ? 'at least ' : ''}${c.orders}`)
      .join(', ');
    return shapeResult(ctx, {
      summary: nothingRead(coverage)
        ? `Orders at risk on ${where(conn)}: nothing could be read${nextCursor === undefined ? '' : '; more rows on the next page'}.`
        : `${lowerBound ? 'At least ' : ''}${distinct} distinct order(s) at risk on ${where(conn)}${text === '' ? '' : `: ${text}`}${nextCursor === undefined ? '' : '; more rows on the next page'}.`,
      notes,
      format,
      resume: { rows: page, at: (shown) => ({ nextCursor: encodeCursor(offset + shown, limit, binding) }) },
      blocks: [
        {
          source: 'coverage',
          rows: coverage,
          columns: ['part', 'tool', 'status', 'detail'],
          format: 'table',
        },
        {
          source: 'counts',
          rows: countRows,
          columns: ['reason', 'orders', 'exact', 'who_must_act'],
          format: 'table',
        },
        { source: 'by shop', rows: groups, columns: ['shop_id', 'shop_name', 'reason', 'orders'] },
        {
          source: 'orders at risk',
          rows: page,
          columns: [
            'order_id',
            'shop_id',
            'shop_name',
            'state',
            'reason',
            'deadline',
            'hours',
            'who_must_act',
          ],
        },
      ],
      structured: {
        connection: conn.name,
        coverage,
        counts: countRows,
        byShop: groups,
        items: page,
        totalCount: all.length,
        ordersAtRisk: { distinct, atLeast: lowerBound },
        ...(nextCursor === undefined ? {} : { nextCursor }),
      },
      meta: { rows: page.length },
    });
  },
});
