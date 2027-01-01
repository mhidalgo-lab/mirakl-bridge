// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { ErrorCode, isMbError } from '../../errors.ts';
import { callMirakl } from '../../mirakl/client.ts';
import { OFFER_COLUMNS, obj, offerRow, scalarRows } from '../../mirakl/normalize.ts';
import { OFFER } from '../../mirakl/operations.ts';
import { linkParts } from '../../output/links.ts';
import { shapeResult } from '../../output/result.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  assertShopGranted,
  codeArg,
  connectionArg,
  offerIdArg,
  resolveConnection,
  where,
} from '../common.ts';
import { getOfferOutput } from '../output-schemas.ts';

const input = z.object({
  connection: connectionArg,
  offer_id: offerIdArg,
  channel: codeArg('Sales channel code to price the offer for.'),
});

export const getOffer: ToolDefinition = defineTool({
  name: 'get_offer',
  title: 'Get one offer',
  description:
    'Read a single offer by its numeric offer id, with every field Mirakl returns for it: discount, minimum and maximum order quantity, description, logistic class, active flag and inactivity reasons. Use get_product_offers to compare sellers of a product. Not paged.',
  kind: 'read',
  group: 'offers',
  shopScope: 'check',
  roles: ['operator', 'seller'],
  cost: 1,
  inputSchema: input,
  outputSchema: getOfferOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    let data: unknown;
    try {
      ({ data } = await callMirakl(ctx, conn, OFFER, {
        path: { offer: args.offer_id },
        query: { pricing_channel_code: args.channel },
      }));
    } catch (error) {
      // With a shop allowlist a missing offer is worded like an offer of another shop: the caller learns nothing about
      // which ids exist among shops it is not granted (P2-12).
      if (isMbError(error) && error.code === ErrorCode.NotFound) assertShopGranted(conn, undefined, 'offer');
      throw error;
    }
    const offer = obj(data);
    const row = offerRow(offer);
    // Shop allowlist: a record of another shop, or without a shop, is "not found" and nothing of it is returned.
    assertShopGranted(conn, row.shop_id, 'offer');
    const notes: string[] = [];
    if (row.active === false) notes.push('The offer is inactive: see inactivity_reasons in the offer block.');
    const links = linkParts(conn, 'offer', [args.offer_id]);
    notes.push(...links.notes);
    const fields = scalarRows(offer);
    return shapeResult(ctx, {
      summary: `Offer ${args.offer_id} on ${where(conn)}${row.active === undefined ? '' : row.active ? ': active' : ': inactive'}.`,
      notes,
      blocks: [
        { source: 'offer', rows: [row], columns: OFFER_COLUMNS, format: 'json' },
        { source: 'offer fields', rows: fields, columns: ['field', 'value'] },
        ...links.blocks,
      ],
      structured: { connection: conn.name, offer: row, fields, ...links.structured },
    });
  },
});
