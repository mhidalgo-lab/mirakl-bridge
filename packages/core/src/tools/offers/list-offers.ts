// SPDX-License-Identifier: Apache-2.0
// Offers in bulk. The operator reads the OF51 CSV export as a delta since a date (a bounded window, so one call never
// pulls the whole marketplace); a seller pages through the shop's own offers (OF21), or reads the same delta for the
// shop. The asynchronous export (OF52/OF53) starts with a POST and is out of reach in v1; MCP Tasks (P8-10) may carry
// it later.
import { z } from 'zod';
import { ErrorCode, MbError } from '../../errors.ts';
import { callMirakl } from '../../mirakl/client.ts';
import { parseCsv } from '../../mirakl/csv.ts';
import { arr, obj, offerRow } from '../../mirakl/normalize.ts';
import { OFFERS_EXPORT, SHOP_OFFERS } from '../../mirakl/operations.ts';
import { shapeResult } from '../../output/result.ts';
import { bindingHash, decodeCursor, encodeCursor } from '../../paging.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  connectionArg,
  cursorArg,
  dateTimeArg,
  formatArg,
  limitArg,
  operatorOnly,
  resolveConnection,
  shopIdsArg,
  shopNameArg,
  where,
} from '../common.ts';
import { resolveShopFilter, SHOP_RESOLVE_COST } from '../shops/resolve-shop.ts';

/** How far back a delta export may start. */
export const OFFER_EXPORT_MAX_DAYS = 30;
const DAY_MS = 86_400_000;

const COLUMNS = [
  'offer_id',
  'product_sku',
  'offer_sku',
  'shop_id',
  'shop_name',
  'active',
  'state',
  'price',
  'currency',
  'quantity',
  'last_updated',
] as const;

/** Header names an export may use for each column (compared lower-case with `-` and spaces as `_`). */
const ALIASES: Readonly<Record<(typeof COLUMNS)[number], readonly string[]>> = {
  offer_id: ['offer_id', 'offerid'],
  product_sku: ['product_sku', 'product_id', 'product_sku_id'],
  offer_sku: ['shop_sku', 'offer_sku', 'sku'],
  shop_id: ['shop_id', 'shopid'],
  shop_name: ['shop_name'],
  active: ['active', 'is_active'],
  state: ['state', 'state_code'],
  price: ['price', 'total_price'],
  currency: ['currency', 'currency_iso_code'],
  quantity: ['quantity', 'qty', 'stock'],
  last_updated: ['last_updated', 'date_updated', 'last_modified'],
};

const input = z.object({
  connection: connectionArg,
  shop_ids: shopIdsArg,
  shop_name: shopNameArg,
  updated_from: dateTimeArg(
    `Offers changed on or after (operator: required, at most ${OFFER_EXPORT_MAX_DAYS} days back)`,
  ),
  limit: limitArg(100, 20),
  cursor: cursorArg,
  format: formatArg,
});

type Row = Record<string, string | number | boolean | undefined>;

const normHeader = (h: string): string =>
  h
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

function number(value: string | undefined, decimalComma: boolean): number | undefined {
  if (value === undefined) return undefined;
  const t = decimalComma ? value.trim().replace(/^(-?\d+),(\d+)$/, '$1.$2') : value.trim();
  if (t === '' || !/^-?\d+(?:\.\d+)?$/.test(t)) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

/** Offer rows from an OF51 export; undefined when the header has none of the columns we know. */
export function exportRows(text: string): Row[] | undefined {
  const { header, records, delimiter } = parseCsv(text);
  const index = new Map<string, number>();
  header.forEach((h, i) => {
    const k = normHeader(h);
    if (!index.has(k)) index.set(k, i);
  });
  const col = (name: (typeof COLUMNS)[number]): number | undefined => {
    for (const a of ALIASES[name]) {
      const i = index.get(a);
      if (i !== undefined) return i;
    }
    return undefined;
  };
  const at = Object.fromEntries(COLUMNS.map((c) => [c, col(c)])) as Record<
    (typeof COLUMNS)[number],
    number | undefined
  >;
  if (Object.values(at).every((i) => i === undefined)) return undefined;
  const comma = delimiter === ';';
  return records.map((rec) => {
    const get = (c: (typeof COLUMNS)[number]): string | undefined => {
      const i = at[c];
      const v = i === undefined ? undefined : rec[i];
      return v === undefined || v.trim() === '' ? undefined : v.trim();
    };
    const active = get('active')?.toLowerCase();
    return {
      offer_id: number(get('offer_id'), false),
      product_sku: get('product_sku'),
      offer_sku: get('offer_sku'),
      shop_id: number(get('shop_id'), false),
      shop_name: get('shop_name'),
      active: active === 'true' ? true : active === 'false' ? false : undefined,
      state: get('state'),
      price: number(get('price'), comma),
      currency: get('currency'),
      quantity: number(get('quantity'), comma),
      last_updated: get('last_updated'),
    };
  });
}

export const listOffers: ToolDefinition = defineTool({
  name: 'list_offers',
  title: 'List or export offers in bulk',
  description: `List offers in bulk, as an export: for an operator every offer changed since a date (updated_from required, at most ${OFFER_EXPORT_MAX_DAYS} days back; optional shop_ids filter), for a seller the shop's own offers. One row per offer with price, stock, state and shop; deleted and inactive offers appear in the delta. Use get_product_offers to compare sellers of given products, get_offer for one offer id. Paged: pass nextCursor back as cursor. Seller listing without updated_from only; the delta is capped by limit and says how many rows it read.`,
  kind: 'read',
  group: 'offers',
  roles: ['operator', 'seller'],
  cost: 1 + SHOP_RESOLVE_COST,
  inputSchema: input,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    operatorOnly(conn, args, ['shop_ids', 'shop_name']);
    const shops = await resolveShopFilter(ctx, conn, args, args, args.format);
    if (shops.kind === 'ambiguous') return shops.output;
    const { cursor, format, limit, ...question } = args;
    const binding = bindingHash({ tool: 'list_offers', connection: conn.name, ...question, limit });
    const notes: string[] = [];

    if (args.updated_from === undefined && conn.role === 'operator')
      throw new MbError(
        ErrorCode.InputInvalid,
        'updated_from is required for an operator: the export is a delta since a date, never the whole marketplace.',
        {
          hint: `Pass updated_from, for example one day back, at most ${OFFER_EXPORT_MAX_DAYS} days.`,
        },
      );

    if (args.updated_from === undefined) {
      // A seller's own offers, offset paging (OF21).
      const page = cursor === undefined ? undefined : decodeCursor(cursor, binding);
      const offset = typeof page?.page === 'number' ? page.page : 0;
      const { data } = await callMirakl(ctx, conn, SHOP_OFFERS, { query: { max: limit, offset } });
      const body = obj(data);
      const rows: Row[] = arr(body['offers']).map((o) => {
        const r = offerRow(o);
        return {
          offer_id: r.offer_id,
          product_sku: r.product_sku,
          offer_sku: r.offer_sku,
          shop_id: r['shop_id'],
          shop_name: r.shop_name,
          active: r.active,
          state: r.state,
          price: r.price,
          currency: r.currency,
          quantity: r.quantity,
        };
      });
      const total = typeof body['total_count'] === 'number' ? body['total_count'] : undefined;
      const nextCursor =
        rows.length > 0 && total !== undefined && offset + rows.length < total
          ? encodeCursor(offset + rows.length, limit, binding)
          : undefined;
      return shapeResult(ctx, {
        summary: `${rows.length}${total === undefined || total === rows.length ? '' : ` of ${total}`} offer(s) on ${where(conn)}${nextCursor === undefined ? '' : '; more pages exist'}.`,
        notes: rows.length === 0 && cursor === undefined ? ['This shop has no offers.'] : notes,
        format,
        blocks: [{ source: 'offers', rows, columns: COLUMNS }],
        structured: {
          connection: conn.name,
          items: rows,
          ...(total === undefined ? {} : { totalCount: total }),
          ...(nextCursor === undefined ? {} : { nextCursor }),
        },
        meta: { rows: rows.length },
      });
    }

    // The delta export (OF51): one request, not paged upstream.
    if (cursor !== undefined)
      throw new MbError(
        ErrorCode.CursorInvalid,
        'The delta export is not paged: there is no cursor to use.',
        {
          hint: 'Leave cursor out, or narrow updated_from and shop_ids.',
        },
      );
    const since = Date.parse(args.updated_from);
    if (!Number.isFinite(since))
      throw new MbError(ErrorCode.InputInvalid, 'updated_from is not a valid date.', {
        hint: 'Use ISO 8601, e.g. 2026-01-31T00:00:00Z.',
      });
    const oldest = ctx.clock.now() - OFFER_EXPORT_MAX_DAYS * DAY_MS;
    if (since < oldest)
      throw new MbError(
        ErrorCode.InputInvalid,
        `updated_from is more than ${OFFER_EXPORT_MAX_DAYS} days back: a wider window would read too much of the marketplace.`,
        {
          hint: `Use a date within the last ${OFFER_EXPORT_MAX_DAYS} days and move it forward in steps, or ask for one product with get_product_offers.`,
        },
      );
    const { data } = await callMirakl<string>(ctx, conn, OFFERS_EXPORT, {
      query: { last_request_date: args.updated_from },
    });
    const all = exportRows(typeof data === 'string' ? data : '');
    if (all === undefined)
      throw new MbError(
        ErrorCode.UpstreamError,
        'The offer export has a header this tool does not recognise.',
        {
          hint: 'Read single offers with get_offer or get_product_offers instead.',
        },
      );
    const ids = shops.ids;
    const matched =
      ids === undefined
        ? all
        : all.filter((r) => typeof r['shop_id'] === 'number' && ids.includes(r['shop_id']));
    const rows = matched.slice(0, limit);
    if (ids !== undefined)
      notes.push(
        `shop_ids was applied to the ${all.length} row(s) read from the export: Mirakl sends every shop's changes.`,
      );
    if (matched.length > rows.length)
      notes.push(
        `Showing ${rows.length} of ${matched.length} changed offer(s). Raise limit (up to 100), narrow updated_from, or filter with shop_ids.`,
      );
    if (rows.length === 0) notes.push('No offers changed since that date.');
    return shapeResult(ctx, {
      summary: `${rows.length} of ${matched.length} offer(s) changed since ${args.updated_from} on ${where(conn)}; ${all.length} row(s) read.`,
      notes,
      format,
      blocks: [{ source: 'offers', rows, columns: COLUMNS }],
      structured: {
        connection: conn.name,
        items: rows,
        rowsRead: all.length,
        rowsMatched: matched.length,
        rowsShown: rows.length,
      },
      meta: { rows: rows.length },
    });
  },
});
