// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { callMirakl } from '../../mirakl/client.ts';
import { arr, customerRow, num, ORDER_COLUMNS, obj, orderRow } from '../../mirakl/normalize.ts';
import { ORDERS } from '../../mirakl/operations.ts';
import { shapeResult } from '../../output/result.ts';
import { bindingHash, decodeCursor, encodeCursor } from '../../paging.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  commercialIdsArg,
  connectionArg,
  cursorArg,
  dateTimeArg,
  endOfDay,
  formatArg,
  grantedRowsNote,
  keepGrantedRows,
  limitArg,
  operatorOnly,
  orderIdsArg,
  orderStatesArg,
  productSkusArg,
  refuseReversedRanges,
  resolveConnection,
  shopIdsArg,
  shopNameArg,
  where,
} from '../common.ts';
import { searchOrdersOutput } from '../output-schemas.ts';
import { resolveShopFilter, SHOP_RESOLVE_COST } from '../shops/resolve-shop.ts';

const input = z.object({
  connection: connectionArg,
  order_ids: orderIdsArg,
  commercial_ids: commercialIdsArg,
  shop_ids: shopIdsArg,
  shop_name: shopNameArg,
  product_skus: productSkusArg,
  states: orderStatesArg,
  created_from: dateTimeArg('Created on or after'),
  created_to: dateTimeArg('Created before (a date alone covers that whole day, UTC)'),
  updated_from: dateTimeArg('Last updated on or after'),
  updated_to: dateTimeArg('Last updated before (a date alone covers that whole day, UTC)'),
  has_incident: z
    .boolean()
    .optional()
    .describe('true: only orders with an open incident; false: only without.'),
  limit: limitArg(100, 20),
  cursor: cursorArg,
  format: formatArg,
});

export const searchOrders: ToolDefinition = defineTool({
  name: 'search_orders',
  title: 'Search orders',
  description:
    'List and search marketplace orders by state, shop, contained product SKU, creation or update date, open incident, or order and commercial ids. One row per order (one Mirakl order per seller) with state, shop, dates, line count and total. Use get_order for the lines, refunds and shipments of one order, and diagnose_order to explain why an order is stuck. Paged: pass nextCursor back as cursor.',
  kind: 'read',
  group: 'orders',
  shopScope: 'filter',
  roles: ['operator', 'seller'],
  cost: 1 + SHOP_RESOLVE_COST,
  inputSchema: input,
  outputSchema: searchOrdersOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    operatorOnly(conn, args, ['commercial_ids', 'shop_ids', 'shop_name', 'product_skus']);
    refuseReversedRanges(args, ['created', 'updated']);
    const shops = await resolveShopFilter(ctx, conn, args, args, args.format);
    if (shops.kind === 'ambiguous') return shops.output;
    const { cursor, format, limit, ...question } = args;
    const binding = bindingHash({ tool: 'search_orders', connection: conn.name, ...question });
    const page = cursor === undefined ? { page: 0, size: limit } : decodeCursor(cursor, binding);
    const offset = typeof page.page === 'number' ? page.page : 0;
    const { data } = await callMirakl(ctx, conn, ORDERS, {
      query: {
        order_ids: args.order_ids,
        commercial_ids: args.commercial_ids,
        shop_ids: shops.ids,
        product_skus: args.product_skus,
        order_state_codes: args.states,
        start_date: args.created_from,
        end_date: endOfDay(args.created_to),
        start_update_date: args.updated_from,
        end_update_date: endOfDay(args.updated_to),
        has_incident: args.has_incident,
        max: page.size,
        offset,
      },
    });
    const body = obj(data);
    // Customer id and name join each row only when this connection turns customer data on (ADR-0013).
    const showCustomers = conn.customerData === true;
    const read = arr(body['orders']);
    // Defence in depth for a shop allowlist: rows whose shop is missing or not granted are dropped (fail closed).
    const granted = keepGrantedRows(conn, read, (o) => orderRow(o).shop_id);
    const rows = granted.rows.map((o) => {
      const row = orderRow(o);
      if (!showCustomers) return row;
      const c = customerRow(o);
      return { ...row, customer_id: c.customer_id, customer_name: c.name };
    });
    const total = num(body['total_count']);
    const next = offset + read.length;
    const more = total !== undefined ? next < total : read.length === page.size;
    const nextCursor = more && read.length > 0 ? encodeCursor(next, page.size, binding) : undefined;
    const notes: string[] = [...shops.notes];
    if (granted.dropped > 0) notes.push(grantedRowsNote(granted.dropped));
    if (total === undefined) notes.push('Mirakl did not return a total count; more pages may exist.');
    if (rows.length === 0 && cursor === undefined)
      notes.push('No orders match. Dates are compared in UTC; widen the date range or remove a filter.');
    return shapeResult(ctx, {
      summary: (shownOf) => {
        const n = shownOf(rows);
        // Cut: the range ends at the last row shown, as the cursor does.
        const end = n < rows.length ? offset + read.indexOf(granted.rows[n - 1]) + 1 : next;
        return `${n}${total === undefined ? '' : ` of ${total}`} order(s) on ${where(conn)}${read.length > 0 ? `, rows ${offset + 1}-${end}` : ''}.`;
      },
      notes,
      format,
      resume: {
        rows,
        at: (shown) => ({
          nextCursor: encodeCursor(offset + read.indexOf(granted.rows[shown - 1]) + 1, page.size, binding),
        }),
      },
      blocks: [
        {
          source: 'orders',
          rows,
          columns: showCustomers ? [...ORDER_COLUMNS, 'customer_id', 'customer_name'] : ORDER_COLUMNS,
        },
      ],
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
