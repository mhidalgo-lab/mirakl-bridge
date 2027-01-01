// SPDX-License-Identifier: Apache-2.0
// Offers in bulk. The operator reads the OF51 CSV export as a delta since a date (a bounded window, so one call never
// pulls the whole marketplace); a seller pages through the shop's own offers (OF21), or reads the same delta for the
// shop. The asynchronous export (OF52/OF53) starts with a POST and stays unused; MCP Tasks (ADR-0030) can run this
// call in the background.
import { z } from 'zod';
import { ErrorCode, isMbError, MbError } from '../../errors.ts';
import { callMirakl } from '../../mirakl/client.ts';
import { parseCsv } from '../../mirakl/csv.ts';
import { arr, obj, offerRow } from '../../mirakl/normalize.ts';
import { OFFERS_EXPORT, SHOP_OFFERS } from '../../mirakl/operations.ts';
import { type Counted, shapeResult } from '../../output/result.ts';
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
  shopAllowlist,
  shopIdsArg,
  shopNameArg,
  where,
} from '../common.ts';
import { listOffersOutput } from '../output-schemas.ts';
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
  'updated',
] as const;

/** Header names an export may use for each column (compared lower-case with `-` and spaces as `_`). */
const ALIASES: Readonly<Record<(typeof COLUMNS)[number], readonly string[]>> = {
  offer_id: ['offer_id', 'offerid'],
  product_sku: ['product_sku', 'productsku', 'product_id', 'productid', 'product_sku_id'],
  offer_sku: ['shop_sku', 'shopsku', 'offer_sku', 'offersku', 'sku'],
  shop_id: ['shop_id', 'shopid'],
  shop_name: ['shop_name', 'shopname'],
  active: ['active', 'is_active', 'isactive'],
  state: ['state', 'state_code', 'statecode'],
  price: ['price', 'total_price', 'totalprice'],
  currency: ['currency', 'currency_iso_code', 'currencyisocode'],
  quantity: ['quantity', 'qty', 'stock'],
  updated: [
    'updated',
    'last_updated',
    'lastupdated',
    'date_updated',
    'dateupdated',
    'last_modified',
    'lastmodified',
  ],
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

/** Most records read from one export: bounds memory when the response is large but under the byte cap. */
export const OFFER_EXPORT_MAX_RECORDS = 200_000;

export interface OfferExport {
  readonly rows: Row[];
  /** Reading stopped at the record cap: the export had more records. */
  readonly truncated: boolean;
  /** Rows whose price text was present but is not a plain number (a thousands separator, a currency sign ...). */
  readonly unparsedPrices: number;
  /** The header has a column we recognise as the shop id (a shop filter needs it). */
  readonly hasShopColumn: boolean;
}

/** Offer rows from an OF51 export; undefined when the header has none of the columns we know. */
export function exportRows(text: string): Row[] | undefined {
  return readOfferExport(text)?.rows;
}

/**
 * Offer rows from an OF51 export, with what could not be read. Prices are plain decimals: a `,` decimal mark is
 * accepted only when the file is `;`-delimited, and a thousands separator or currency sign makes the price unparsed.
 */
export function readOfferExport(text: string): OfferExport | undefined {
  const { header, records, delimiter, truncated } = parseCsv(text, { maxRecords: OFFER_EXPORT_MAX_RECORDS });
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
  let unparsedPrices = 0;
  const rows = records.map((rec) => {
    const get = (c: (typeof COLUMNS)[number]): string | undefined => {
      const i = at[c];
      const v = i === undefined ? undefined : rec[i];
      return v === undefined || v.trim() === '' ? undefined : v.trim();
    };
    const active = get('active')?.toLowerCase();
    const priceText = get('price');
    const price = number(priceText, comma);
    if (priceText !== undefined && price === undefined) unparsedPrices++;
    return {
      offer_id: number(get('offer_id'), false),
      product_sku: get('product_sku'),
      offer_sku: get('offer_sku'),
      shop_id: number(get('shop_id'), false),
      shop_name: get('shop_name'),
      active: active === 'true' ? true : active === 'false' ? false : undefined,
      state: get('state'),
      price,
      currency: get('currency'),
      quantity: number(get('quantity'), comma),
      updated: get('updated'),
    };
  });
  return { rows, truncated, unparsedPrices, hasShopColumn: at.shop_id !== undefined };
}

export const listOffers: ToolDefinition = defineTool({
  name: 'list_offers',
  title: 'List or export offers in bulk',
  description: `List offers in bulk, as an export: for an operator every offer changed since a date (updated_from required, at most ${OFFER_EXPORT_MAX_DAYS} days back; optional shop_ids filter), for a seller the shop's own offers. One row per offer with price, stock, state and shop; deleted and inactive offers show in the delta. Use get_product_offers to compare sellers of given products, get_offer for one offer id. Paged: pass nextCursor back as cursor. The delta shows up to limit rows and, for an operator without a shop restriction, says how many rows it read, which limit does not reduce.`,
  kind: 'read',
  group: 'offers',
  shopScope: 'filter',
  roles: ['operator', 'seller'],
  cost: 1 + SHOP_RESOLVE_COST,
  inputSchema: input,
  outputSchema: listOffersOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    operatorOnly(conn, args, ['shop_ids', 'shop_name']);
    const shops = await resolveShopFilter(ctx, conn, args, args, args.format);
    if (shops.kind === 'ambiguous') return shops.output;
    const { cursor, format, limit, ...question } = args;
    const binding = bindingHash({ tool: 'list_offers', connection: conn.name, ...question, limit });
    const notes: (string | Counted)[] = [...shops.notes];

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
        summary: (shownOf) => {
          const n = shownOf(rows);
          return `${n}${total === undefined || total === n ? '' : ` of ${total}`} offer(s) on ${where(conn)}${nextCursor === undefined && n === rows.length ? '' : '; more pages exist'}.`;
        },
        notes: rows.length === 0 && cursor === undefined ? ['This shop has no offers.'] : notes,
        format,
        resume: { rows, at: (shown) => ({ nextCursor: encodeCursor(offset + shown, limit, binding) }) },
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

    // The delta export (OF51): one request per page, not paged upstream. The delta is read again and sliced in memory
    // at the offset the cursor carries.
    const deltaPage = cursor === undefined ? undefined : decodeCursor(cursor, binding);
    const offset = typeof deltaPage?.page === 'number' ? deltaPage.page : 0;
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
    let data: string;
    try {
      ({ data } = await callMirakl<string>(ctx, conn, OFFERS_EXPORT, {
        query: { last_request_date: args.updated_from },
      }));
    } catch (error) {
      if (isMbError(error) && error.code === ErrorCode.LimitResponseTooLarge)
        throw new MbError(
          ErrorCode.LimitResponseTooLarge,
          'The offer export since that date is larger than the response limit.',
          {
            hint: 'Move updated_from later (a shorter window) and read the delta in steps. limit does not help: it caps rows shown, not the export size.',
          },
        );
      throw error;
    }
    const read = readOfferExport(typeof data === 'string' ? data : '');
    const all = read?.rows;
    if (read === undefined || all === undefined)
      throw new MbError(
        ErrorCode.UpstreamError,
        'The offer export has a header this tool does not recognise.',
        {
          hint: 'Read single offers with get_offer or get_product_offers instead.',
        },
      );
    const ids = shops.ids;
    if (ids !== undefined && !read.hasShopColumn)
      throw new MbError(
        ErrorCode.UpstreamError,
        'The offer export has no shop id column this tool recognises, so it cannot be filtered by shop.',
        {
          hint: 'Leave out shop_ids and shop_name, or read a shop with get_shop and its offers with get_product_offers.',
        },
      );
    const matched =
      ids === undefined
        ? all
        : all.filter((r) => typeof r['shop_id'] === 'number' && ids.includes(r['shop_id']));
    const rows = matched.slice(offset, offset + limit);
    const nextOffset = offset + rows.length;
    const nextCursor =
      rows.length > 0 && nextOffset < matched.length ? encodeCursor(nextOffset, limit, binding) : undefined;
    // A grant limited to some shops learns only what matched: the export holds every shop's changes, and its size,
    // like its truncation, is marketplace-wide information (review core #1).
    const narrowed = shopAllowlist(conn) !== undefined;
    if (ids !== undefined)
      notes.push(
        narrowed
          ? "shop_ids was applied to the export: Mirakl sends every shop's changes, only the shops you may see are counted."
          : `shop_ids was applied to the ${all.length} row(s) read from the export: Mirakl sends every shop's changes.`,
      );
    if (nextCursor !== undefined)
      notes.push(
        (shownOf) =>
          `Showing ${shownOf(rows)} of ${matched.length} changed offer(s). Pass nextCursor back as cursor for the next page (the export is read again for each page, so rows may shift if offers change meanwhile).`,
      );
    if (read.truncated)
      notes.push(
        narrowed
          ? 'The export was cut short, so this list may be missing some changes. Move updated_from later to read the rest.'
          : `The export was cut at ${OFFER_EXPORT_MAX_RECORDS} records: more changed offers exist. Move updated_from later to read the rest.`,
      );
    if (read.unparsedPrices > 0)
      notes.push(
        `${read.unparsedPrices} row(s) have a price this tool could not read as a plain number (shown empty). Prices accept a dot decimal mark, or a comma in a ;-delimited file, with no thousands separator.`,
      );
    if (rows.length === 0)
      notes.push(offset > 0 ? 'No more changed offers on this page.' : 'No offers changed since that date.');
    return shapeResult(ctx, {
      summary: (shownOf) => {
        const n = shownOf(rows);
        return `${n} of ${matched.length} offer(s) changed since ${args.updated_from} on ${where(conn)}${narrowed ? '' : `; ${all.length} row(s) read`}${nextCursor === undefined && n === rows.length ? '' : '; more pages exist'}.`;
      },
      notes,
      format,
      resume: {
        rows,
        at: (shown) => ({ rowsShown: shown, nextCursor: encodeCursor(offset + shown, limit, binding) }),
      },
      blocks: [{ source: 'offers', rows, columns: COLUMNS }],
      structured: {
        connection: conn.name,
        items: rows,
        ...(narrowed ? {} : { rowsRead: all.length }),
        rowsMatched: matched.length,
        rowsShown: rows.length,
        ...(nextCursor === undefined ? {} : { nextCursor }),
        ...(narrowed ? {} : { exportTruncated: read.truncated }),
        unparsedPrices: read.unparsedPrices,
      },
      meta: { rows: rows.length },
    });
  },
});
