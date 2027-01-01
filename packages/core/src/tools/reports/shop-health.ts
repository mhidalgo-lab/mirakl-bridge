// SPDX-License-Identifier: Apache-2.0
// Composite report: how one shop, or the shops that most need attention, are doing. Everything is counted from what
// Mirakl returned (orders, imports, the shop list) in a fixed number of requests, whatever the number of shops: the
// marketplace-wide queries are read once (one page each) and grouped by shop here, instead of asking per shop.
// Summaries and notes carry counts and codes only; shop names stay inside the enveloped blocks (ADR-0008).
import { z } from 'zod';
import { ErrorCode, MbError } from '../../errors.ts';
import { type CallResult, callMirakl } from '../../mirakl/client.ts';
import { arr, num, obj, orderRow, str } from '../../mirakl/normalize.ts';
import { OFFER_IMPORTS, ORDERS, PRODUCT_IMPORTS, SHOPS } from '../../mirakl/operations.ts';
import { readAheadByName } from '../../mirakl/read-ahead.ts';
import { shapeResult } from '../../output/result.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  connectionArg,
  dateTimeArg,
  formatArg,
  limitArg,
  mayRead,
  resolveConnection,
  SEVERAL_SHOPS_SKIP,
  shopAllowlist,
  shopIdArg,
  shopNameArg,
  singleShopQuery,
  where,
} from '../common.ts';
import { reportShopHealthOutput } from '../output-schemas.ts';
import { resolveShopFilter, SHOP_RESOLVE_COST } from '../shops/resolve-shop.ts';
import {
  COVERAGE_COLUMNS,
  type CoverageRow,
  coverageGapNote,
  nothingRead,
  type PartRead,
  readPart,
} from './read-part.ts';

const DAY_MS = 86_400_000;
/** Imports are read for this many days when `updated_from` is not given. */
export const DEFAULT_WINDOW_DAYS = 7;
const PAGE = 100;
/** Requests of the report itself; resolving a shop_name adds up to SHOP_RESOLVE_COST (ADR-0009). */
const BASE_COST = 6;
const FAILED_IMPORT = new Set(['FAILED', 'TRANSFORMATION_FAILED']);
const CODE_RE = /^[A-Z][A-Z0-9_]{0,39}$/;

/** The ranking score, documented in the tool description: late and incident weigh 3, failed imports 2, waiting 1. */
export function healthScore(c: {
  late: number;
  incidents: number;
  waiting: number;
  failedImports: number;
  notOpen: boolean;
}): number {
  return 3 * c.late + 3 * c.incidents + c.waiting + 2 * c.failedImports + (c.notOpen ? 5 : 0);
}

const COLUMNS = [
  'shop_id',
  'shop_name',
  'state',
  'waiting_acceptance',
  'late_shipping',
  'open_incidents',
  'failed_imports',
  'offers',
  'score',
  'issues',
  'who_must_act',
] as const;

type CountMap = Map<number, number>;
type OrderQuery = Record<string, string | boolean | readonly string[]>;
const bump = (m: CountMap, id: number | undefined, allowed?: readonly number[]) => {
  // With a shop allowlist only granted shops are counted (fail closed: a missing shop is not granted).
  if (id !== undefined && (allowed === undefined || allowed.includes(id))) m.set(id, (m.get(id) ?? 0) + 1);
};
const unknownOr = (m: CountMap | undefined, id: number): number | 'unknown' =>
  m === undefined ? 'unknown' : (m.get(id) ?? 0);

export const reportShopHealth: ToolDefinition = defineTool({
  name: 'report_shop_health',
  title: 'Report shop health',
  description: `Report how one shop (shop_id or shop_name) or the worst limit shops do: state, unaccepted orders, late shipments, open incidents, failed imports in the last 7 days (or since updated_from), offers, who must act (SHOP or OPERATOR). Ranked by score: 3 per late shipment, 3 per incident, 1 per backlog order, 2 per failed import, 5 if not open; score 0 is left out. Counts are lower bounds (one page of 100 orders per query); no refunds. Lists what it could not read. Operator only. Cold call: up to ${BASE_COST + SHOP_RESOLVE_COST} Mirakl requests. For one order use diagnose_order. Not paged.`,
  kind: 'read',
  group: 'reports',
  shopScope: 'filter',
  roles: ['operator'],
  cost: BASE_COST + SHOP_RESOLVE_COST,
  reads: ['list_shops', 'search_orders', 'list_product_imports'],
  inputSchema: z.object({
    connection: connectionArg,
    shop_id: shopIdArg.describe('One shop id to report on. Omit to rank the worst shops.'),
    shop_name: shopNameArg,
    limit: limitArg(20, 5).describe('How many of the worst shops to show (1-20) when shop_id is not given.'),
    updated_from: dateTimeArg('Failed imports counted from this date; default 7 days ago'),
    format: formatArg,
  }),
  outputSchema: reportShopHealthOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator']);
    const now = ctx.clock.now();
    const since = args.updated_from ?? new Date(now - DEFAULT_WINDOW_DAYS * DAY_MS).toISOString();
    const allowed = shopAllowlist(conn);
    const resolved = await resolveShopFilter(ctx, conn, args, { shop_id: args.shop_id }, args.format);
    if (resolved.kind === 'ambiguous') return resolved.output;
    // A shop was asked for (id or name): report on it. With an allowlist and no shop asked for, the ranking covers the
    // granted shops only, and the shop filters below carry the allowlist.
    const asked = args.shop_id !== undefined || args.shop_name !== undefined;
    const shopId = asked ? resolved.ids?.[0] : undefined;
    const single = shopId !== undefined;
    const shopFilter = single
      ? { shop_ids: [shopId] }
      : allowed === undefined
        ? {}
        : { shop_ids: resolved.ids };
    const coverage: CoverageRow[] = [];

    // The six reads do not depend on each other: they are sent ahead, the shop list first and alone, and consumed below
    // in order. Reads the caller may not make are left out.
    // Import lists filter by one shop at most: a grant limited to several shops skips them (never read unfiltered).
    const importShop = single ? { shop_id: shopId } : singleShopQuery(conn, allowed);
    const readShopList = () =>
      callMirakl(ctx, conn, SHOPS, { query: { ...shopFilter, paginate: true, max: PAGE, offset: 0 } });
    const readOrders = (query: OrderQuery) => () =>
      callMirakl(ctx, conn, ORDERS, { query: { ...query, ...shopFilter, max: PAGE } });
    const readProductImports = () =>
      callMirakl(ctx, conn, PRODUCT_IMPORTS, { query: { last_request_date: since, ...importShop } });
    const readOfferImports = () =>
      callMirakl(ctx, conn, OFFER_IMPORTS, { query: { start_date: since, ...importShop } });
    const take = await readAheadByName<CallResult<unknown>>(
      ctx,
      conn,
      [
        ['shops', mayRead(ctx, 'list_shops'), readShopList],
        ['waiting', mayRead(ctx, 'search_orders'), readOrders({ order_state_codes: ['WAITING_ACCEPTANCE'] })],
        ['late', mayRead(ctx, 'search_orders'), readOrders({ order_state_codes: ['SHIPPING'] })],
        ['incidents', mayRead(ctx, 'search_orders'), readOrders({ has_incident: true })],
        ['products', mayRead(ctx, 'list_product_imports') && importShop !== undefined, readProductImports],
        ['offers', mayRead(ctx, 'list_product_imports') && importShop !== undefined, readOfferImports],
      ],
      // An unknown shop id ends the call after the shop list: nothing else is sent for it.
      (name, first) => !(single && name === 'shops') || arr(obj(first.data)['shops']).length > 0,
    );

    // 1. The shop list: state, name and offer count.
    const shops = await readPart(ctx, coverage, 'shops (state, offer count)', 'list_shops', async () => {
      const { data } = await take('shops');
      const body = obj(data);
      const rows = arr(body['shops'])
        .map(obj)
        .filter((s) => allowed === undefined || allowed.includes(num(s['shop_id']) ?? -1));
      const total = num(body['total_count']);
      return {
        value: rows,
        partial:
          total !== undefined && total > rows.length
            ? `${rows.length} of ${total} shops read; shops beyond the first ${rows.length} show without state or name.`
            : undefined,
      };
    });
    if (single && shops !== undefined && shops.length === 0)
      throw new MbError(ErrorCode.NotFound, `No shop with id ${shopId} on ${where(conn)}.`, {
        hint: 'Check the id with list_shops.',
      });

    // 2. Orders: three marketplace-wide queries, grouped by shop.
    const orderPart = async (
      part: string,
      key: string,
      measure: (rows: ReturnType<typeof orderRow>[]) => ReturnType<typeof orderRow>[],
      exactFromTotal: boolean,
    ): Promise<CountMap | undefined> =>
      readPart(ctx, coverage, part, 'search_orders', async () => {
        const { data } = await take(key);
        const body = obj(data);
        const rows = arr(body['orders']).map(orderRow);
        const total = num(body['total_count']);
        const counts: CountMap = new Map();
        for (const o of measure(rows)) bump(counts, o.shop_id, allowed);
        const more = total !== undefined && total > rows.length;
        // One shop's own total is exact; across shops only the page is grouped.
        if (single && exactFromTotal && total !== undefined && shopId !== undefined)
          counts.set(shopId, total);
        return {
          value: counts,
          partial:
            more && !(single && exactFromTotal)
              ? `${rows.length} of ${total} orders read; counts are lower bounds.`
              : undefined,
        };
      });
    const waiting = await orderPart('orders waiting for acceptance', 'waiting', (r) => r, true);
    const late = await orderPart(
      'orders in shipping past the deadline',
      'late',
      (r) =>
        r.filter((o) => {
          const t = o.shipping_deadline === undefined ? Number.NaN : Date.parse(o.shipping_deadline);
          return !Number.isNaN(t) && t < now;
        }),
      false,
    );
    const incidents = await orderPart('orders with an open incident', 'incidents', (r) => r, true);

    // 3. Failed imports in the window.
    const importPart = <T>(part: string, run: () => Promise<PartRead<T>>) => {
      if (importShop !== undefined) return readPart(ctx, coverage, part, 'list_product_imports', run);
      coverage.push({
        part,
        tool: 'list_product_imports',
        status: 'not granted',
        detail: SEVERAL_SHOPS_SKIP,
      });
      return Promise.resolve(undefined);
    };
    const failedProducts = await importPart('product imports', async () => {
      const { data } = await take('products');
      const counts: CountMap = new Map();
      for (const t of arr(obj(data)['product_import_trackings']).map(obj))
        if (FAILED_IMPORT.has(str(t['import_status']) ?? '')) bump(counts, num(t['shop_id']), allowed);
      return { value: counts };
    });
    const failedOffers = await importPart('offer imports', async () => {
      const { data } = await take('offers');
      const body = obj(data);
      const counts: CountMap = new Map();
      for (const t of arr(body['data']).map(obj))
        if (FAILED_IMPORT.has(str(t['status']) ?? '')) bump(counts, num(t['shop_id']), allowed);
      return {
        value: counts,
        partial:
          str(body['next_page_token']) === undefined
            ? undefined
            : 'Only the first page of offer imports was read.',
      };
    });
    const importsRead = failedProducts !== undefined || failedOffers !== undefined;
    const failedFor = (id: number): number | 'unknown' =>
      importsRead ? (failedProducts?.get(id) ?? 0) + (failedOffers?.get(id) ?? 0) : 'unknown';

    // 4. One row per shop, with the score and who must act.
    const known = new Map<number, Record<string, unknown>>();
    for (const s of shops ?? []) {
      const id = num(s['shop_id']);
      if (id !== undefined) known.set(id, s);
    }
    const ids = new Set<number>(single ? [shopId as number] : []);
    if (!single) {
      for (const m of [waiting, late, incidents, failedProducts, failedOffers])
        for (const id of m?.keys() ?? []) ids.add(id);
      for (const [id, s] of known) {
        const state = str(s['shop_state']);
        if (state !== undefined && state !== 'OPEN') ids.add(id);
      }
    }
    const rows = [...ids].map((id) => {
      const s = known.get(id);
      const rawState = s === undefined ? undefined : str(s['shop_state']);
      const state = rawState !== undefined && CODE_RE.test(rawState) ? rawState : 'unknown';
      const n = (m: CountMap | undefined) => (m === undefined ? 0 : (m.get(id) ?? 0));
      const failed = (failedProducts?.get(id) ?? 0) + (failedOffers?.get(id) ?? 0);
      const notOpen = state !== 'OPEN' && state !== 'unknown';
      const issues: string[] = [];
      if (n(late) > 0) issues.push('LATE_SHIPPING');
      if (n(incidents) > 0) issues.push('OPEN_INCIDENT');
      if (n(waiting) > 0) issues.push('WAITING_ACCEPTANCE');
      if (failed > 0) issues.push('FAILED_IMPORTS');
      if (notOpen) issues.push('SHOP_NOT_OPEN');
      const who = [
        ...(issues.some((i) => i !== 'SHOP_NOT_OPEN') ? ['SHOP'] : []),
        ...(notOpen ? ['OPERATOR'] : []),
      ];
      const offers = s === undefined ? undefined : num(s['offers_count']);
      return {
        shop_id: id,
        shop_name: s === undefined ? 'unknown' : (str(s['shop_name']) ?? 'unknown'),
        state,
        waiting_acceptance: unknownOr(waiting, id),
        late_shipping: unknownOr(late, id),
        open_incidents: unknownOr(incidents, id),
        failed_imports: failedFor(id),
        offers: offers ?? 'unknown',
        score: healthScore({
          late: n(late),
          incidents: n(incidents),
          waiting: n(waiting),
          failedImports: failed,
          notOpen,
        }),
        issues: issues.length > 0 ? issues.join(',') : 'NONE',
        who_must_act: who.length > 0 ? who.join(',') : 'NONE',
      };
    });
    rows.sort((a, b) => b.score - a.score || a.shop_id - b.shop_id);
    const shown = single ? rows : rows.filter((r) => r.score > 0).slice(0, args.limit);

    const notes = [
      'Who must act: SHOP answers orders, ships, resolves incidents and fixes imports; OPERATOR reviews a shop that is suspended or closed, and arbitrates an incident the shop and customer cannot settle.',
      'Refunds are not included: Mirakl reports them per order line, not as a count.',
      ...(single ? [] : ['Shops scoring 0 are left out; the score is documented in the tool description.']),
      ...(coverageGapNote(coverage) === undefined
        ? []
        : [`${coverageGapNote(coverage)} Columns from a part not read show unknown or lower bounds.`]),
    ];
    const readCount = coverage.filter((c) => c.status === 'read').length;
    return shapeResult(ctx, {
      summary: (shownOf) =>
        nothingRead(coverage)
          ? `Shop health on ${where(conn)}: nothing could be read (${ctx.budget.used} Mirakl requests).`
          : `Shop health on ${where(conn)}: ${shownOf(shown)} shop(s) shown${single ? '' : ` of ${rows.length} with something to act on`}; ${readCount} of ${coverage.length} parts read in full (${ctx.budget.used} Mirakl requests).`,
      notes,
      format: args.format,
      blocks: [
        { source: 'shop health', rows: shown, columns: COLUMNS },
        { source: 'coverage', rows: coverage, columns: COVERAGE_COLUMNS, format: 'table' },
      ],
      structured: {
        connection: conn.name,
        window: { importsSince: since },
        items: shown,
        coverage,
        ...(single ? {} : { shopsWithIssues: rows.length }),
      },
      meta: { rows: shown.length },
    });
  },
});
