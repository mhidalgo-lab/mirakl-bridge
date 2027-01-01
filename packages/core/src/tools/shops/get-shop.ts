// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { ErrorCode, isMbError, MbError } from '../../errors.ts';
import { callMirakl } from '../../mirakl/client.ts';
import { arr, num, obj, str } from '../../mirakl/normalize.ts';
import { ACCOUNT, SHOP_DOCUMENTS, SHOPS } from '../../mirakl/operations.ts';
import { linkParts } from '../../output/links.ts';
import { shapeResult } from '../../output/result.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  assertShopGranted,
  connectionArg,
  formatArg,
  notEnabledNote,
  operatorOnly,
  resolveConnection,
  shopIdArg,
  shopNameArg,
  where,
} from '../common.ts';
import { getShopOutput } from '../output-schemas.ts';
import { resolveShopFilter, SHOP_RESOLVE_COST } from './resolve-shop.ts';

const input = z.object({
  connection: connectionArg,
  shop_id: shopIdArg.describe(
    'Shop (seller) id, e.g. 2001. Required for operators; sellers always read their own shop.',
  ),
  shop_name: shopNameArg,
  include_documents: z
    .boolean()
    .default(true)
    .describe('Also list the documents the shop uploaded (metadata only, never the files).'),
  format: formatArg,
});

const hours = (seconds: number | undefined): number | undefined =>
  seconds === undefined ? undefined : Math.round((seconds / 3600) * 10) / 10;

/**
 * The shop fields we show, picked one by one. A01 and S20 also return bank details, billing and contact information:
 * nothing is copied wholesale, so none of it can reach the output.
 */
export function shopDetails(s: unknown): Record<string, string | number | boolean | undefined> {
  const r = obj(s);
  return {
    shop_id: num(r['shop_id']),
    shop_name: str(r['shop_name']),
    state: str(r['shop_state']),
    suspension_type: str(r['suspension_type']),
    closed_from: str(r['closed_from']),
    closed_to: str(r['closed_to']),
    kyc_status: str(obj(r['kyc'])['status']),
    premium: typeof r['premium'] === 'boolean' ? r['premium'] : undefined,
    created: str(r['date_created']),
    approval_rate: num(r['approval_rate']),
    approval_delay_hours: hours(num(r['approval_delay'])),
    message_response_delay_hours: hours(num(r['order_messages_response_delay'])),
    grade: num(r['grade']),
    evaluations_count: num(r['evaluations_count']),
    offers_count: num(r['offers_count']),
    orders_count: num(r['orders_count']),
  };
}

const DOCUMENT_COLUMNS = ['document_id', 'type', 'file_name', 'uploaded'] as const;

export const getShop: ToolDefinition = defineTool({
  name: 'get_shop',
  title: 'Get one shop (seller) profile',
  description:
    'Show one shop profile: state, closing dates, suspension type, identity-check status, performance indicators (approval rate and delay, response time in hours, grade, evaluations, offers and orders counts) and the documents on file. Missing indicators show as unknown. Give the shop id or its name; list_shops finds ids. Not paged.',
  kind: 'read',
  group: 'shops',
  shopScope: 'filter',
  roles: ['operator', 'seller'],
  cost: 2 + SHOP_RESOLVE_COST,
  inputSchema: input,
  outputSchema: getShopOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    operatorOnly(conn, args, ['shop_id', 'shop_name']);
    const shops = await resolveShopFilter(ctx, conn, args, args, args.format, 'one');
    if (shops.kind === 'ambiguous') return shops.output;
    const requested = shops.ids?.[0];
    if (conn.role === 'operator' && requested === undefined) {
      throw new MbError(
        ErrorCode.InputInvalid,
        'shop_id or shop_name is required with an operator credential.',
        {
          hint: 'Pass the shop id or its name; list_shops shows both.',
        },
      );
    }
    let raw: unknown;
    if (conn.role === 'seller') {
      raw = (await callMirakl(ctx, conn, ACCOUNT)).data;
    } else {
      const found = arr(
        obj((await callMirakl(ctx, conn, SHOPS, { query: { shop_ids: [requested as number] } })).data)[
          'shops'
        ],
      );
      if (found.length === 0) {
        throw new MbError(ErrorCode.NotFound, `No shop with id ${requested} on ${where(conn)}.`, {
          hint: 'Check the id with list_shops.',
        });
      }
      raw = found[0];
      // Defence in depth for a shop allowlist: the shop answered must be a granted one.
      assertShopGranted(conn, num(obj(raw)['shop_id']), 'shop');
    }
    const shop = shopDetails(raw);
    const shopId = typeof shop['shop_id'] === 'number' ? shop['shop_id'] : requested;
    // S30 may be absent on an instance or refused for a credential: the profile still answers (as get_order does).
    let documentsUnavailable = false;
    let documentsData: unknown;
    if (args.include_documents) {
      try {
        documentsData = (
          await callMirakl(
            ctx,
            conn,
            SHOP_DOCUMENTS,
            conn.role === 'operator' && shopId !== undefined ? { query: { shop_ids: [shopId] } } : {},
          )
        ).data;
      } catch (error) {
        if (
          !isMbError(error) ||
          (error.code !== ErrorCode.NotFound && error.code !== ErrorCode.UpstreamForbidden)
        )
          throw error;
        documentsUnavailable = true;
      }
    }
    const documents =
      args.include_documents && !documentsUnavailable
        ? arr(obj(documentsData)['shop_documents']).map((d) => {
            const r = obj(d);
            return {
              document_id: str(r['id']),
              type: str(r['type']),
              file_name: str(r['file_name']),
              uploaded: str(r['date_uploaded']),
            };
          })
        : [];
    const unknown = Object.entries(shop)
      .filter(([k, v]) => v === undefined && ['approval_rate', 'grade', 'state'].includes(k))
      .map(([k]) => k);
    const rows = Object.entries(shop).map(([field, value]) => ({
      field,
      value: value === undefined ? 'unknown' : value,
    }));
    const links = linkParts(conn, 'shop', [shopId]);
    return shapeResult(ctx, {
      summary: `Shop ${shopId ?? '(own shop)'} on ${where(conn)}${typeof shop['state'] === 'string' ? '' : ': state unknown'}${args.include_documents && !documentsUnavailable ? `; ${documents.length} document(s) on file` : ''}.`,
      notes: [
        ...shops.notes,
        ...(unknown.length > 0
          ? [`Mirakl did not report: ${unknown.join(', ')}. Shown as unknown, not as zero.`]
          : []),
        ...(documentsUnavailable ? [notEnabledNote('Shop documents')] : []),
        'Documents are metadata only; bank, billing and contact details are never shown.',
        ...links.notes,
      ],
      format: args.format,
      blocks: [
        { source: 'shop', rows, columns: ['field', 'value'] },
        { source: 'shop documents', rows: documents, columns: DOCUMENT_COLUMNS },
        ...links.blocks,
      ],
      structured: {
        connection: conn.name,
        shop,
        ...(args.include_documents
          ? documentsUnavailable
            ? { documents: [], documentsAvailable: false }
            : { documents, documentsAvailable: true }
          : {}),
        ...links.structured,
      },
    });
  },
});
