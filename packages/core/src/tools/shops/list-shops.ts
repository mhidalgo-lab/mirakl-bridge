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
  grantedRowsNote,
  keepGrantedRows,
  limitArg,
  narrowShops,
  resolveConnection,
  shopIdsArg,
  where,
} from '../common.ts';
import { listShopsOutput } from '../output-schemas.ts';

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
  shopScope: 'filter',
  roles: ['operator'],
  cost: 1,
  inputSchema: input,
  outputSchema: listShopsOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator']);
    const shopIds = narrowShops(conn, args.shop_ids);
    const { cursor, format, limit, ...question } = args;
    const binding = bindingHash({ tool: 'list_shops', connection: conn.name, ...question });
    const page = cursor === undefined ? { page: 0, size: limit } : decodeCursor(cursor, binding);
    const offset = typeof page.page === 'number' ? page.page : 0;
    const { data } = await callMirakl(ctx, conn, SHOPS, {
      query: {
        shop_ids: shopIds,
        updated_since: args.updated_from,
        paginate: true,
        max: page.size,
        offset,
      },
    });
    const body = obj(data);
    const read = arr(body['shops']).map(shopRow);
    const granted = keepGrantedRows(conn, read, (s) => s.shop_id);
    const rows = granted.rows;
    const total = num(body['total_count']);
    const next = offset + read.length;
    const more = total !== undefined ? next < total : read.length === page.size;
    const nextCursor = more && read.length > 0 ? encodeCursor(next, page.size, binding) : undefined;
    return shapeResult(ctx, {
      summary: (shownOf) => {
        const n = shownOf(rows);
        // Cut: the range ends at the last row shown, as the cursor does.
        const end = n < rows.length ? offset + read.indexOf(rows[n - 1] as (typeof read)[number]) + 1 : next;
        return `${n}${total === undefined ? '' : ` of ${total}`} shop(s) on ${where(conn)}${read.length > 0 ? `, rows ${offset + 1}-${end}` : ''}.`;
      },
      notes: [
        ...(granted.dropped > 0 ? [grantedRowsNote(granted.dropped)] : []),
        ...(rows.length === 0 && cursor === undefined ? ['No shops match these filters.'] : []),
      ],
      format,
      resume: {
        rows,
        at: (shown) => ({
          nextCursor: encodeCursor(
            offset + read.indexOf(rows[shown - 1] as (typeof read)[number]) + 1,
            page.size,
            binding,
          ),
        }),
      },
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
