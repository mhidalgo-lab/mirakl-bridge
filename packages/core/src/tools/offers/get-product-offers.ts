// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { callMirakl } from '../../mirakl/client.ts';
import { arr, OFFER_COLUMNS, obj, offerRow, str } from '../../mirakl/normalize.ts';
import { PRODUCT_OFFERS } from '../../mirakl/operations.ts';
import { shapeResult } from '../../output/result.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  codeArg,
  connectionArg,
  formatArg,
  grantedRowsNote,
  keepGrantedRows,
  operatorOnly,
  resolveConnection,
  shopIdsArg,
  shopNameArg,
  where,
} from '../common.ts';
import { getProductOffersOutput } from '../output-schemas.ts';
import { resolveShopFilter, SHOP_RESOLVE_COST } from '../shops/resolve-shop.ts';

const input = z.object({
  connection: connectionArg,
  product_skus: z
    .array(z.string().regex(/^[A-Za-z0-9_.:/-]{1,100}$/, 'a product SKU without commas or spaces'))
    .min(1)
    .max(100)
    .describe('Product SKUs as known to the marketplace catalog, up to 100, e.g. ["PRD-TENT-2P"].'),
  channel: codeArg('Sales channel code; only offers sellable on it are returned, priced for it.'),
  all_offers: z
    .boolean()
    .default(false)
    .describe('true also returns inactive offers (with their inactivity reasons).'),
  shop_ids: shopIdsArg,
  shop_name: shopNameArg,
  format: formatArg,
});

export const getProductOffers: ToolDefinition = defineTool({
  name: 'get_product_offers',
  title: 'Offers for products',
  description:
    'List the seller offers for up to 100 products by product SKU: shop, price, stock quantity, state, lead time and channels, with inactive offers and their inactivity reasons on request. Use it to see which sellers sell a product, why an offer is not buyable, or price and stock per seller. Shops by id or name. Use get_offer for one offer by its id. Not paged.',
  kind: 'read',
  group: 'offers',
  shopScope: 'filter',
  roles: ['operator', 'seller'],
  cost: 1 + SHOP_RESOLVE_COST,
  inputSchema: input,
  outputSchema: getProductOffersOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    operatorOnly(conn, args, ['shop_ids', 'shop_name']);
    const shops = await resolveShopFilter(ctx, conn, args, args, args.format);
    if (shops.kind === 'ambiguous') return shops.output;
    // A SKU given twice is one product: asked once and counted once.
    const skus = [...new Set(args.product_skus)];
    const { data } = await callMirakl(ctx, conn, PRODUCT_OFFERS, {
      query: {
        product_ids: skus,
        channel_codes: args.channel === undefined ? undefined : [args.channel],
        pricing_channel_code: args.channel,
        all_offers: args.all_offers,
        shop_ids: shops.ids,
      },
    });
    const products = arr(obj(data)['products']).map(obj);
    const granted = keepGrantedRows(
      conn,
      products.flatMap((p) => arr(p['offers']).map((o) => offerRow(o, str(p['product_sku'])))),
      (o) => o.shop_id,
    );
    const rows = granted.rows;
    const withOffers = new Set(rows.map((r) => r.product_sku));
    const returned = new Set(products.map((p) => str(p['product_sku'])));
    const missing = skus.filter((s) => !returned.has(s)).length;
    const noOffers = skus.filter((s) => returned.has(s) && !withOffers.has(s)).length;
    const notes: string[] = [...shops.notes];
    if (granted.dropped > 0) notes.push(grantedRowsNote(granted.dropped));
    if (missing > 0)
      notes.push(
        `${missing} SKU(s) were not returned: unknown to the catalog, or without any offer${args.all_offers ? '' : ' (inactive offers are hidden; try all_offers true)'}.`,
      );
    if (noOffers > 0) notes.push(`${noOffers} product(s) have no offer matching the filters.`);
    if (!args.all_offers)
      notes.push(
        'Only active offers are shown; set all_offers true to include inactive ones with their reasons.',
      );
    return shapeResult(ctx, {
      summary: `${rows.length} offer(s) for ${withOffers.size} of ${skus.length} product(s) on ${where(conn)}.`,
      notes,
      format: args.format,
      blocks: [{ source: 'offers', rows, columns: OFFER_COLUMNS }],
      structured: { connection: conn.name, items: rows },
      meta: { rows: rows.length },
    });
  },
});
