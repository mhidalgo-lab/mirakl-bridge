// SPDX-License-Identifier: Apache-2.0
// Composite report: what changed since a time, for a daily operations summary (P6-14). Orders, offers, shops, imports
// and message threads updated inside a bounded window (at most 7 days back). Counts always come first; the detail rows
// are one sorted list paged by cursor. Everything it forwards from other tools is a count, a code or an id; names stay
// inside enveloped blocks.
import { z } from 'zod';
import { ErrorCode, MbError } from '../../errors.ts';
import { type CallResult, callMirakl } from '../../mirakl/client.ts';
import { arr, num, obj, orderRow, shopRow, str } from '../../mirakl/normalize.ts';
import {
  OFFER_IMPORTS,
  OFFERS_EXPORT,
  ORDERS,
  PRODUCT_IMPORTS,
  SHOPS,
  THREADS,
} from '../../mirakl/operations.ts';
import { type Read, readAheadByName } from '../../mirakl/read-ahead.ts';
import { shapeResult } from '../../output/result.ts';
import { bindingHash, decodeCursor, encodeCursor } from '../../paging.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  connectionArg,
  cursorArg,
  dateTimeArg,
  formatArg,
  keepGrantedRows,
  limitArg,
  mayRead,
  narrowShops,
  normaliseDateTime,
  operatorOnly,
  PAGE_SHIFT_NOTE,
  requiredDateTimeArg,
  resolveConnection,
  SEVERAL_SHOPS_SKIP,
  shopAllowlist,
  shopIdsArg,
  singleShopQuery,
  where,
} from '../common.ts';
import { readOfferExport } from '../offers/list-offers.ts';
import { reportWhatChangedOutput } from '../output-schemas.ts';
import { type CoverageRow, coverageGapNote, degradedOutcome } from './read-part.ts';

const DAY_MS = 86_400_000;
/** How far back `updated_from` may reach. */
export const CHANGED_MAX_DAYS = 7;
/** Rows read for one part; a bigger window is counted, not listed. */
const READ_MAX = 100;
/** How long after the first page a cursor may still page a report whose window has since slid out of range. */
const CURSOR_GRACE_MS = 3_600_000;

interface ChangeRow {
  kind: string;
  id: string | number | undefined;
  shop_id: number | undefined;
  shop_name: string | undefined;
  state: string | undefined;
  updated: string | undefined;
}
interface CountRow {
  readonly part: string;
  readonly changed: number;
  readonly exact: boolean;
}

const CODE_RE = /^[A-Z][A-Z0-9_]{0,39}$/;
const safeCode = (v: string | undefined): string | undefined =>
  v !== undefined && CODE_RE.test(v) ? v : undefined;

const input = z.object({
  connection: connectionArg,
  shop_ids: shopIdsArg.describe('Only these shops: orders, offers, shops and imports. Operator only.'),
  updated_from: requiredDateTimeArg(`Changes on or after (required, at most ${CHANGED_MAX_DAYS} days back)`),
  updated_to: dateTimeArg('Last changed before (default: now)'),
  limit: limitArg(100, 20),
  cursor: cursorArg,
  format: formatArg,
});

/** The instant of an upstream date, or NaN when it is missing or not a date. Without a zone it is UTC on every host. */
const instantOf = (iso: string | undefined): number =>
  iso === undefined ? Number.NaN : Date.parse(normaliseDateTime(iso));

/**
 * Splits rows by the window. A row whose date is missing or unreadable is neither in nor out: it is counted apart, and
 * the count of its part is then a lower bound.
 */
function splitByWindow<T>(
  rows: readonly T[],
  dateOf: (row: T) => string | undefined,
  from: number,
  to: number | undefined,
): { inside: T[]; undated: number } {
  const inside: T[] = [];
  let undated = 0;
  for (const row of rows) {
    const t = instantOf(dateOf(row));
    if (Number.isNaN(t)) undated++;
    else if (t >= from && (to === undefined || t < to)) inside.push(row);
  }
  return { inside, undated };
}

/** The coverage sentence about rows left out because their date cannot be read; empty when there are none. */
const undatedDetail = (n: number, what: string): string =>
  n === 0 ? '' : ` ${n} more ${what} have no readable date, so they may be in the window: not counted.`;

export const reportWhatChanged: ToolDefinition = defineTool({
  name: 'report_what_changed',
  title: 'Report: what changed',
  description: `Daily operations summary of what was updated in the marketplace since a time: counts and a newest-first list (orders by state, shops, imports, threads, the delta export). Needs updated_from, at most ${CHANGED_MAX_DAYS} days back; updated_to optional. A coverage table says which parts were read, capped or unreadable. Go deeper with search_orders, list_offers or list_threads. Paged: pass nextCursor back as cursor. Cold call: up to 6 Mirakl requests.`,
  kind: 'read',
  group: 'reports',
  shopScope: 'filter',
  roles: ['operator', 'seller'],
  cost: 6,
  reads: ['search_orders', 'list_offers', 'list_shops', 'list_product_imports', 'list_threads'],
  inputSchema: input,
  outputSchema: reportWhatChangedOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    operatorOnly(conn, args, ['shop_ids']);
    // Shop allowlist: orders, offers and shops are filtered; imports are narrowed by their shop; threads cannot be.
    const scoped = shopAllowlist(conn) !== undefined;
    const shopIds = narrowShops(conn, args.shop_ids);
    const now = ctx.clock.now();
    const { cursor, format, limit, ...question } = args;
    const from = Date.parse(args.updated_from);
    const to = args.updated_to === undefined ? undefined : Date.parse(args.updated_to);
    if (Number.isNaN(from) || (to !== undefined && Number.isNaN(to)))
      throw new MbError(ErrorCode.InputInvalid, 'updated_from or updated_to is not a valid date.', {
        hint: 'Use ISO 8601, e.g. 2026-01-31T00:00:00Z.',
      });
    // A cursor is never proof that the window was checked (it can be made by hand), so the window is checked on every
    // call. The clock keeps moving while someone pages, so a cursor gets a grace period: the later pages of a report
    // that was valid when it started are still served.
    const grace = cursor === undefined ? 0 : CURSOR_GRACE_MS;
    if (from < now - CHANGED_MAX_DAYS * DAY_MS - grace)
      throw new MbError(
        ErrorCode.InputInvalid,
        `updated_from is more than ${CHANGED_MAX_DAYS} days back: the report covers a bounded window.`,
        {
          hint: `Use a date within the last ${CHANGED_MAX_DAYS} days, and run the report again for earlier days.`,
        },
      );
    if (to !== undefined && to <= from)
      throw new MbError(ErrorCode.InputInvalid, 'updated_to must be after updated_from.', {
        hint: 'Swap the two dates or leave updated_to out.',
      });
    const binding = bindingHash({ tool: 'report_what_changed', connection: conn.name, ...question, limit });
    const offset = cursor === undefined ? 0 : Number(decodeCursor(cursor, binding).page);

    const coverage: CoverageRow[] = [];
    const counts: CountRow[] = [];
    const rows: ChangeRow[] = [];
    let ordersByState: Array<{ state: string; orders: number }> = [];

    // Imports filter by one shop at most: with an allowlist of several shops they are skipped, never read unfiltered.
    // One shop is passed upstream; several (without an allowlist) are read for every shop and cut down afterwards.
    const importShop = singleShopQuery(conn, shopIds);
    // The reads do not depend on each other: those that will be made are sent ahead and consumed below in order.
    const planned: Array<[name: string, tool: string, applies: boolean, read: Read<CallResult<unknown>>]> = [
      [
        'orders',
        'search_orders',
        true,
        () =>
          callMirakl(ctx, conn, ORDERS, {
            query: {
              start_update_date: args.updated_from,
              end_update_date: args.updated_to,
              shop_ids: shopIds,
              max: READ_MAX,
              offset: 0,
            },
          }),
      ],
      [
        'offers',
        'list_offers',
        true,
        () => callMirakl(ctx, conn, OFFERS_EXPORT, { query: { last_request_date: args.updated_from } }),
      ],
      [
        'shops',
        'list_shops',
        conn.role === 'operator',
        () =>
          callMirakl(ctx, conn, SHOPS, {
            query: {
              shop_ids: shopIds,
              updated_since: args.updated_from,
              paginate: true,
              max: READ_MAX,
              offset: 0,
            },
          }),
      ],
      [
        'product imports',
        'list_product_imports',
        importShop !== undefined,
        () =>
          callMirakl(ctx, conn, PRODUCT_IMPORTS, {
            query: { last_request_date: args.updated_from, ...importShop },
          }),
      ],
      [
        'offer imports',
        'list_product_imports',
        importShop !== undefined,
        () =>
          callMirakl(ctx, conn, OFFER_IMPORTS, {
            query: { start_date: args.updated_from, end_date: args.updated_to, ...importShop },
          }),
      ],
      [
        'message threads',
        'list_threads',
        !scoped,
        () => callMirakl(ctx, conn, THREADS, { query: { updated_since: args.updated_from } }),
      ],
    ];
    const take = await readAheadByName(
      ctx,
      conn,
      planned.map(([name, tool, applies, read]) => [name, applies && mayRead(ctx, tool), read]),
    );

    /** One part: granted, within budget, and degrading on a refusal. */
    async function part(
      name: string,
      tool: string,
      applies: boolean,
      read: () => Promise<{ detail: string; partial: boolean }>,
      notApplicable = 'Operator credentials only.',
    ): Promise<void> {
      if (!applies || !mayRead(ctx, tool)) {
        coverage.push({
          part: name,
          tool,
          status: 'not granted',
          detail: applies ? `The caller does not hold ${tool}.` : notApplicable,
        });
        return;
      }
      if (!ctx.budget.canSpend(1)) {
        coverage.push({
          part: name,
          tool,
          status: 'skipped (budget)',
          detail: 'The call budget was spent before this part.',
        });
        return;
      }
      try {
        const r = await read();
        coverage.push({ part: name, tool, status: r.partial ? 'partial' : 'read', detail: r.detail });
      } catch (error) {
        const outcome = degradedOutcome(error);
        if (outcome === undefined) throw error;
        coverage.push({ part: name, tool, status: outcome.status, detail: outcome.detail });
      }
    }

    await part('orders', 'search_orders', true, async () => {
      const { data } = await take('orders');
      const body = obj(data);
      const read = keepGrantedRows(conn, arr(body['orders']).map(orderRow), (o) => o.shop_id).rows;
      const total = num(body['total_count']) ?? read.length;
      const by = new Map<string, number>();
      for (const o of read) {
        const s = safeCode(o.state) ?? 'OTHER';
        by.set(s, (by.get(s) ?? 0) + 1);
      }
      ordersByState = [...by]
        .map(([state, orders]) => ({ state, orders }))
        .sort((a, b) => b.orders - a.orders);
      for (const o of read)
        rows.push({
          kind: 'order',
          id: o.order_id,
          shop_id: o.shop_id,
          shop_name: o.shop_name,
          state: safeCode(o.state),
          updated: o.updated,
        });
      counts.push({ part: 'orders', changed: total, exact: true });
      return {
        partial: total > read.length,
        detail:
          total > read.length
            ? `Read ${read.length} of ${total} order(s); the state counts cover those ${read.length}.`
            : `Read ${read.length} order(s).`,
      };
    });

    await part('offers', 'list_offers', true, async () => {
      const { data } = await take('offers');
      const read = readOfferExport(typeof data === 'string' ? data : '');
      if (read === undefined) throw new MbError(ErrorCode.NotFound, 'unrecognised export header');
      const all = read.rows;
      const ids = shopIds;
      if (scoped && all.length > 0 && !all.some((r) => typeof r['shop_id'] === 'number'))
        throw new MbError(
          ErrorCode.NotFound,
          'the export has no shop column, so it cannot be limited to shops',
        );
      const ofShops = all.filter(
        (r) => ids === undefined || (typeof r['shop_id'] === 'number' && ids.includes(r['shop_id'])),
      );
      // Mirakl applied updated_from; only an updated_to needs the date of each row.
      const { inside: matched, undated } =
        to === undefined
          ? { inside: ofShops, undated: 0 }
          : splitByWindow(
              ofShops,
              (r) => (typeof r['updated'] === 'string' ? r['updated'] : undefined),
              from,
              to,
            );
      for (const r of matched.slice(0, READ_MAX))
        rows.push({
          kind: 'offer',
          id: typeof r['offer_id'] === 'number' ? r['offer_id'] : undefined,
          shop_id: typeof r['shop_id'] === 'number' ? r['shop_id'] : undefined,
          shop_name: typeof r['shop_name'] === 'string' ? r['shop_name'] : undefined,
          state: r['active'] === true ? 'ACTIVE' : r['active'] === false ? 'INACTIVE' : undefined,
          updated: typeof r['updated'] === 'string' ? r['updated'] : undefined,
        });
      counts.push({ part: 'offers', changed: matched.length, exact: !read.truncated && undated === 0 });
      return {
        partial: matched.length > READ_MAX || read.truncated || undated > 0,
        // With a shop allowlist only what matched is told: the export's own size is marketplace-wide.
        detail: `Counted ${matched.length} changed offer(s)${scoped ? '' : ` in ${all.length} export row(s)`}${matched.length > READ_MAX ? `; the first ${READ_MAX} are listed` : ''}${read.truncated ? '; the export was cut short, so more changed offers exist' : ''}.${undatedDetail(undated, 'offer(s)')}`,
      };
    });

    await part('shops', 'list_shops', conn.role === 'operator', async () => {
      const { data } = await take('shops');
      const body = obj(data);
      const page = arr(body['shops']);
      const granted = keepGrantedRows(conn, page.map(shopRow), (s) => s.shop_id).rows;
      const { inside: read, undated } =
        to === undefined
          ? { inside: granted, undated: 0 }
          : splitByWindow(granted, (s) => s.last_updated, from, to);
      const total = num(body['total_count']) ?? read.length;
      for (const s of read)
        rows.push({
          kind: 'shop',
          id: s.shop_id,
          shop_id: s.shop_id,
          shop_name: s.shop_name,
          state: safeCode(s.state),
          updated: s.last_updated,
        });
      const exact = to === undefined || (total <= READ_MAX && undated === 0);
      counts.push({ part: 'shops', changed: to === undefined ? total : read.length, exact });
      const more = total > page.length;
      return {
        partial: !exact || more,
        // With a shop allowlist the total is not told: it may count shops outside the grant.
        detail: `Read ${granted.length} shop(s)${more ? (scoped ? '; more exist' : ` of ${total}`) : ''}.${undatedDetail(undated, 'shop(s)')}`,
      };
    });

    const cutImportsByShop = !scoped && shopIds !== undefined && shopIds.length > 1;
    const inShops = (shop: number | undefined): boolean =>
      !cutImportsByShop || (shop !== undefined && (shopIds as readonly number[]).includes(shop));
    await part(
      'product imports',
      'list_product_imports',
      importShop !== undefined,
      async () => {
        const { data } = await take('product imports');
        const granted = keepGrantedRows(conn, arr(obj(data)['product_import_trackings']), (t) =>
          num(obj(t)['shop_id']),
        ).rows.filter((t) => inShops(num(obj(t)['shop_id'])));
        const { inside: read, undated } = splitByWindow(
          granted,
          (t) => str(obj(t)['date_created']),
          from,
          to,
        );
        for (const t of read) {
          const r = obj(t);
          rows.push({
            kind: 'product_import',
            id: num(r['import_id']),
            shop_id: num(r['shop_id']),
            shop_name: undefined,
            state: safeCode(str(r['import_status'])),
            updated: str(r['date_created']),
          });
        }
        counts.push({ part: 'product imports', changed: read.length, exact: undated === 0 });
        return {
          partial: undated > 0,
          detail: `Read ${read.length} product import(s).${undatedDetail(undated, 'import(s)')}`,
        };
      },
      SEVERAL_SHOPS_SKIP,
    );

    await part(
      'offer imports',
      'list_product_imports',
      importShop !== undefined,
      async () => {
        const { data } = await take('offer imports');
        const body = obj(data);
        const granted = keepGrantedRows(conn, arr(body['data']), (t) => num(obj(t)['shop_id'])).rows.filter(
          (t) => inShops(num(obj(t)['shop_id'])),
        );
        const { inside: read, undated } = splitByWindow(
          granted,
          (t) => str(obj(t)['date_created']),
          from,
          to,
        );
        for (const t of read) {
          const r = obj(t);
          rows.push({
            kind: 'offer_import',
            id: num(r['import_id']),
            shop_id: num(r['shop_id']),
            shop_name: undefined,
            state: safeCode(str(r['status'])),
            updated: str(r['date_created']),
          });
        }
        const more = str(body['next_page_token']) !== undefined;
        counts.push({ part: 'offer imports', changed: read.length, exact: !more && undated === 0 });
        return {
          partial: more || undated > 0,
          detail: `Read ${read.length} offer import(s)${more ? '; more exist' : ''}.${undatedDetail(undated, 'import(s)')}`,
        };
      },
      SEVERAL_SHOPS_SKIP,
    );

    await part(
      'message threads',
      'list_threads',
      !scoped,
      async () => {
        const { data } = await take('message threads');
        const body = obj(data);
        const { inside: read, undated } = splitByWindow(
          arr(body['data']),
          (t) => str(obj(t)['date_updated']),
          from,
          to,
        );
        for (const t of read) {
          const r = obj(t);
          rows.push({
            kind: 'thread',
            id: str(r['id']),
            shop_id: undefined,
            shop_name: undefined,
            state: undefined,
            updated: str(r['date_updated']),
          });
        }
        const more = str(body['next_page_token']) !== undefined;
        counts.push({ part: 'message threads', changed: read.length, exact: !more && undated === 0 });
        return {
          partial: more || undated > 0,
          detail: `Read ${read.length} thread(s) from one page${more ? '; more exist' : ''}.${undatedDetail(undated, 'thread(s)')}`,
        };
      },
      'Not read for a grant limited to some shops: threads cannot be filtered by shop.',
    );

    // Newest first by the instant, not the string: timestamps come with different offsets and precisions.
    const instant = (r: ChangeRow): number => {
      const t = instantOf(r.updated);
      return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
    };
    rows.sort((a, b) => {
      const x = instant(a);
      const y = instant(b);
      return x === y ? 0 : y > x ? 1 : -1;
    });
    const page = rows.slice(offset, offset + limit);
    const next = offset + page.length;
    const nextCursor = next < rows.length && page.length > 0 ? encodeCursor(next, limit, binding) : undefined;
    const notes: string[] = [
      `Window: ${args.updated_from} to ${args.updated_to ?? 'now'} (at most ${CHANGED_MAX_DAYS} days back).`,
    ];
    if (cutImportsByShop)
      notes.push(
        'Imports can be filtered by one shop only: they were read for every shop and the rows of other shops than shop_ids were left out.',
      );
    if (cursor !== undefined) notes.push(PAGE_SHIFT_NOTE);
    const gapNote = coverageGapNote(coverage);
    if (gapNote !== undefined) notes.push(gapNote);
    if (counts.some((c) => !c.exact))
      notes.push(
        'Counts with exact false are lower bounds: a part was capped (narrow the window) or has rows without a readable date (see coverage).',
      );
    // Mirakl keeps one update date per record, so an earlier change is hidden by a later one.
    if (to !== undefined && to < now)
      notes.push(
        'Records are placed by their last update (imports by creation): one that changed in the window and again after updated_to is not in these counts.',
      );
    const sentence = counts.map((c) => `${c.part} ${c.changed}`).join(', ');
    return shapeResult(ctx, {
      summary: `Changes since ${args.updated_from} on ${where(conn)}: ${sentence === '' ? 'nothing could be read' : sentence}${nextCursor === undefined ? '' : '; more rows on the next page'}.`,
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
        { source: 'counts', rows: counts, columns: ['part', 'changed', 'exact'], format: 'table' },
        { source: 'orders by state', rows: ordersByState, columns: ['state', 'orders'], format: 'table' },
        {
          source: 'changes',
          rows: page,
          columns: ['kind', 'id', 'shop_id', 'shop_name', 'state', 'updated'],
        },
      ],
      structured: {
        connection: conn.name,
        window: { from: args.updated_from, to: args.updated_to ?? null },
        coverage,
        counts,
        ordersByState,
        items: page,
        totalCount: rows.length,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      },
      meta: { rows: page.length },
    });
  },
});
