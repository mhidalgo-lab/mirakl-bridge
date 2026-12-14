// SPDX-License-Identifier: Apache-2.0
// Composite report: orders close to or past their deadlines, grouped by shop and reason (P6-12). It reads orders (OR11)
// four ways and forwards only counts, our reason codes and the rows' own ids and dates. Shop names and order ids are
// upstream strings: they appear inside enveloped blocks only. Which reasons exist, and who must act on each (L-103),
// are ours.
import { z } from 'zod';
import type { ToolContext } from '../../context.ts';
import { ErrorCode, isMbError } from '../../errors.ts';
import { callMirakl } from '../../mirakl/client.ts';
import type { Connection } from '../../mirakl/connection.ts';
import { arr, num, obj, orderRow } from '../../mirakl/normalize.ts';
import { ORDERS } from '../../mirakl/operations.ts';
import { shapeResult } from '../../output/result.ts';
import { bindingHash, decodeCursor, encodeCursor } from '../../paging.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  connectionArg,
  cursorArg,
  formatArg,
  limitArg,
  mayRead,
  operatorOnly,
  resolveConnection,
  shopIdsArg,
  where,
} from '../common.ts';

const HOUR_MS = 3_600_000;
/** Hours since creation after which an order still waiting for acceptance is reported. Acceptance delays are configured per marketplace. */
export const ACCEPTANCE_LONG_HOURS = 48;
/** Hours since creation after which an order still waiting for the customer debit is reported. */
export const DEBIT_PENDING_LONG_HOURS = 48;
/** An order whose shipping deadline falls within this many hours is "due soon". */
export const DUE_SOON_HOURS = 24;
/** One page of OR11 is read per reason. */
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

export type CoverageStatus = 'read' | 'not granted' | 'unavailable' | 'partial' | 'skipped (budget)';
export interface CoverageRow {
  readonly part: string;
  readonly tool: string;
  readonly status: CoverageStatus;
  readonly detail: string;
}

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
    query: () => ({ has_incident: true }),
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
  shop_ids: shopIdsArg.describe('Only these shops (operator credentials only). Default: every shop.'),
  limit: limitArg(100, 20),
  cursor: cursorArg,
  format: formatArg,
});

/** A refusal from an optional API is "unavailable"; a spent budget is "skipped (budget)". */
function degrade(error: unknown): 'unavailable' | 'skipped (budget)' | undefined {
  if (!isMbError(error)) return undefined;
  if (error.code === ErrorCode.NotFound || error.code === ErrorCode.UpstreamForbidden) return 'unavailable';
  if (error.code === ErrorCode.BudgetExhausted) return 'skipped (budget)';
  return undefined;
}

async function readPart(
  ctx: ToolContext,
  conn: Connection,
  p: Part,
  shopIds: readonly number[] | undefined,
  now: number,
): Promise<{ orders: unknown[]; total: number | undefined } | 'unavailable' | 'skipped (budget)'> {
  if (!ctx.budget.canSpend(1)) return 'skipped (budget)';
  try {
    const { data } = await callMirakl(ctx, conn, ORDERS, {
      query: { ...p.query(now), shop_ids: shopIds, max: READ_MAX, offset: 0 },
    });
    const body = obj(data);
    return { orders: arr(body['orders']), total: num(body['total_count']) };
  } catch (error) {
    const d = degrade(error);
    if (d === undefined) throw error;
    return d;
  }
}

export const reportOrdersAtRisk: ToolDefinition = defineTool({
  name: 'report_orders_at_risk',
  title: 'Report: orders at risk',
  description: `Report the at-risk list by reason code, each with who must act: LATE_SHIPPING, DUE_SOON (within ${DUE_SOON_HOURS}h), INCIDENT_OPEN, DEBIT_PENDING_LONG, and and a long-wait code (over ${ACCEPTANCE_LONG_HOURS}h). Operator: marketplace-wide or shop_ids; seller: its own. Counts come from Mirakl totals; a coverage table says what was read. Use diagnose_order for one order. Paged: pass nextCursor back as cursor.`,
  kind: 'read',
  group: 'reports',
  roles: ['operator', 'seller'],
  cost: PARTS.length,
  reads: ['search_orders'],
  inputSchema: input,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    operatorOnly(conn, args, ['shop_ids']);
    const { cursor, format, limit, ...question } = args;
    const binding = bindingHash({ tool: 'report_orders_at_risk', connection: conn.name, ...question, limit });
    const offset = cursor === undefined ? 0 : Number(decodeCursor(cursor, binding).page);
    const now = ctx.clock.now();
    const coverage: CoverageRow[] = [];
    const counts = new Map<Reason, { count: number; exact: boolean }>();
    const all: RiskRow[] = [];

    for (const p of PARTS) {
      if (!mayRead(ctx, 'search_orders')) {
        coverage.push({
          part: p.part,
          tool: 'search_orders',
          status: 'not granted',
          detail: 'The caller does not hold search_orders.',
        });
        continue;
      }
      const read = await readPart(ctx, conn, p, args.shop_ids, now);
      if (typeof read === 'string') {
        coverage.push({
          part: p.part,
          tool: 'search_orders',
          status: read,
          detail:
            read === 'unavailable'
              ? 'Mirakl refused the read (403 or 404).'
              : 'The call budget was spent before this part.',
        });
        continue;
      }
      const rows = classify(p.part, read.orders, now);
      all.push(...rows);
      const total = read.total ?? read.orders.length;
      const partial = total > read.orders.length;
      if (p.part === 'shipping deadlines') {
        for (const reason of ['LATE_SHIPPING', 'DUE_SOON'] as const)
          counts.set(reason, { count: rows.filter((r) => r.reason === reason).length, exact: !partial });
      } else {
        if (p.reason !== undefined) counts.set(p.reason, { count: total, exact: true });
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

    const notes: string[] = [
      `Thresholds: shipping due soon within ${DUE_SOON_HOURS}h of the deadline; acceptance and debit waiting over ${ACCEPTANCE_LONG_HOURS}h since creation. The acceptance deadline is not an order field and acceptance delays are configured per marketplace, so waiting time is measured from creation.`,
    ];
    const gaps = coverage.filter((c) => c.status !== 'read');
    if (gaps.length > 0)
      notes.push(
        `${gaps.length} of ${coverage.length} part(s) were not fully read (${[...new Set(gaps.map((g) => g.status))].join(', ')}): see coverage.`,
      );
    if (countRows.some((c) => c.exact === false))
      notes.push(
        'Shipping counts are a lower bound: only the first 100 SHIPPING orders were read. Narrow with shop_ids.',
      );
    if (all.length === 0 && gaps.length === 0) notes.push('No order is at risk on these rules.');

    const text = countRows.map((c) => `${c.reason} ${c.orders}`).join(', ');
    return shapeResult(ctx, {
      summary: `${all.length} order(s) at risk on ${where(conn)}${text === '' ? '' : `: ${text}`}${nextCursor === undefined ? '' : '; more rows on the next page'}.`,
      notes,
      format,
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
        totalRows: all.length,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      },
      meta: { rows: page.length },
    });
  },
});
