// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { callMirakl } from '../../mirakl/client.ts';
import { arr, num, obj, SHOP_COLUMNS, shopRow } from '../../mirakl/normalize.ts';
import { SHOPS } from '../../mirakl/operations.ts';
import { shapeResult } from '../../output/result.ts';
import { bindingHash, decodeCursor, encodeCursor } from '../../paging.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  connectionArg,
  cursorArg,
  dateTimeArg,
  formatArg,
  limitArg,
  resolveConnection,
  shopIdsArg,
  where,
} from '../common.ts';

const input = z.object({
  connection: connectionArg,
  shop_ids: shopIdsArg,
  updated_from: dateTimeArg('Shops changed on or after'),
  limit: limitArg(100, 20),
  cursor: cursorArg,
  format: formatArg,
});

export const listShops: ToolDefinition = defineTool({
  name: 'list_shops',
  title: 'List shops (sellers)',
  description:
    'List the marketplace shops (sellers) with state (open, closed, suspended), offer count, approval rate, grade, premium flag and channels; filter by shop ids or recent changes. Operator credentials only. Use get_product_offers to see which shops sell a product. Paged: pass nextCursor back as cursor.',
  kind: 'read',
  group: 'shops',
  roles: ['operator'],
  cost: 1,
  inputSchema: input,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator']);
    const { cursor, format, limit, ...question } = args;
    const binding = bindingHash({ tool: 'list_shops', connection: conn.name, ...question });
    const page = cursor === undefined ? { page: 0, size: limit } : decodeCursor(cursor, binding);
    const offset = typeof page.page === 'number' ? page.page : 0;
    const { data } = await callMirakl(ctx, conn, SHOPS, {
      query: {
        shop_ids: args.shop_ids,
        updated_since: args.updated_from,
        paginate: true,
        max: page.size,
        offset,
      },
    });
    const body = obj(data);
    const rows = arr(body['shops']).map(shopRow);
    const total = num(body['total_count']);
    const next = offset + rows.length;
    const more = total !== undefined ? next < total : rows.length === page.size;
    const nextCursor = more && rows.length > 0 ? encodeCursor(next, page.size, binding) : undefined;
    return shapeResult(ctx, {
      summary: `${rows.length}${total === undefined ? '' : ` of ${total}`} shop(s) on ${where(conn)}${rows.length > 0 ? `, rows ${offset + 1}-${next}` : ''}.`,
      notes: rows.length === 0 && cursor === undefined ? ['No shops match these filters.'] : [],
      format,
      blocks: [{ source: 'shops', rows, columns: SHOP_COLUMNS }],
      structured: {
        connection: conn.name,
        items: rows,
        ...(total === undefined ? {} : { totalCount: total }),
        ...(nextCursor === undefined ? {} : { nextCursor }),
      },
      meta: { rows: rows.length },
    });
  },
});
