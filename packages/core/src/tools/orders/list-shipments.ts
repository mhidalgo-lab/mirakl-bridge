// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { ErrorCode, isMbError } from '../../errors.ts';
import { callMirakl } from '../../mirakl/client.ts';
import { arr, obj, SHIPMENT_COLUMNS, SHIPMENT_STATES, shipmentRow, str } from '../../mirakl/normalize.ts';
import { SHIPMENTS } from '../../mirakl/operations.ts';
import { shapeResult } from '../../output/result.ts';
import { bindingHash, decodeCursor, encodeCursor } from '../../paging.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  connectionArg,
  cursorArg,
  dateTimeArg,
  endOfDay,
  formatArg,
  limitArg,
  notEnabledNote,
  orderIdsArg,
  refuseReversedRanges,
  refuseWhenShopScoped,
  resolveConnection,
  where,
} from '../common.ts';
import { listShipmentsOutput } from '../output-schemas.ts';

const input = z.object({
  connection: connectionArg,
  order_ids: orderIdsArg,
  states: z
    .array(z.enum(SHIPMENT_STATES))
    .min(1)
    .max(8)
    .optional()
    .describe('Shipment states, e.g. ["SHIPPING", "SHIPPED"].'),
  updated_from: dateTimeArg('Last updated on or after'),
  updated_to: dateTimeArg('Last updated before (a date alone covers that whole day, UTC)'),
  limit: limitArg(100, 20),
  cursor: cursorArg,
  format: formatArg,
});

export const listShipments: ToolDefinition = defineTool({
  name: 'list_shipments',
  title: 'List shipments',
  description:
    'List shipments by order ids, shipment state or update date: carrier, tracking number, shipped date, shipped quantity and customer debit state per shipment. Needs the multi-shipment API on the instance. Use get_order for one order with its lines and shipments together. Paged: pass nextCursor back as cursor.',
  kind: 'read',
  group: 'orders',
  shopScope: 'hidden',
  roles: ['operator', 'seller'],
  cost: 1,
  inputSchema: input,
  outputSchema: listShipmentsOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    refuseWhenShopScoped(conn, 'list_shipments');
    refuseReversedRanges(args, ['updated']);
    const { cursor, format, limit, ...question } = args;
    const binding = bindingHash({ tool: 'list_shipments', connection: conn.name, ...question });
    const page = cursor === undefined ? { page: undefined, size: limit } : decodeCursor(cursor, binding);
    const skip = 'skip' in page ? (page.skip ?? 0) : 0;
    // An instance without the multi-shipment API (or a credential not allowed to use it) answers 404 or 403: the
    // answer says so, as list_returns does, instead of failing.
    let data: unknown;
    let unavailable = false;
    try {
      ({ data } = await callMirakl(ctx, conn, SHIPMENTS, {
        query: {
          order_id: args.order_ids,
          shipment_state_code: args.states,
          last_updated_from: args.updated_from,
          last_updated_to: endOfDay(args.updated_to),
          limit: page.size,
          page_token: typeof page.page === 'string' ? page.page : undefined,
        },
      }));
    } catch (error) {
      if (
        !(
          isMbError(error) &&
          (error.code === ErrorCode.NotFound || error.code === ErrorCode.UpstreamForbidden)
        )
      )
        throw error;
      unavailable = true;
    }
    const body = obj(data);
    // A cursor may point inside a page: an answer that could not show all of it goes on there.
    const rows = arr(body['data']).map(shipmentRow).slice(skip);
    const token = str(body['next_page_token']);
    const nextCursor =
      token !== undefined && token.length <= 512 && /^[\x21-\x7e]+$/.test(token)
        ? encodeCursor(token, page.size, binding)
        : undefined;
    return shapeResult(ctx, {
      summary: (shownOf) => {
        const n = shownOf(rows);
        return unavailable
          ? `Shipments are unavailable on ${where(conn)}.`
          : `${n} shipment(s) on ${where(conn)}${nextCursor === undefined && n === rows.length ? '' : '; more pages exist'}.`;
      },
      notes: unavailable
        ? [notEnabledNote('Shipments')]
        : rows.length === 0 && cursor === undefined
          ? ['No shipments match. Widen the dates or remove a state filter.']
          : [],
      format,
      resume: {
        rows,
        at: (shown) => ({
          nextCursor: encodeCursor(
            typeof page.page === 'string' ? page.page : undefined,
            page.size,
            binding,
            skip + shown,
          ),
        }),
      },
      blocks: [{ source: 'shipments', rows, columns: SHIPMENT_COLUMNS }],
      structured: {
        connection: conn.name,
        items: rows,
        available: !unavailable,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      },
      meta: { rows: rows.length },
    });
  },
});
