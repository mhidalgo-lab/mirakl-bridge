// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import {
  CUSTOMER_COLUMNS,
  customerRow,
  ORDER_COLUMNS,
  ORDER_LINE_COLUMNS,
  orderLineRows,
  orderRow,
  SHIPMENT_COLUMNS,
  shipmentRow,
} from '../../mirakl/normalize.ts';
import { shapeResult } from '../../output/result.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  commercialIdArg,
  connectionArg,
  formatArg,
  orderIdArg,
  resolveConnection,
  where,
} from '../common.ts';
import { checkTarget, fetchOrders, fetchShipments } from './fetch.ts';

const input = z.object({
  connection: connectionArg,
  order_id: orderIdArg,
  commercial_id: commercialIdArg,
  include_shipments: z
    .boolean()
    .default(true)
    .describe('Also read the shipments of the order(s) (one more request).'),
  format: formatArg,
});

export const getOrder: ToolDefinition = defineTool({
  name: 'get_order',
  title: 'Get an order with lines',
  description:
    'Get one order by order_id, or every seller order of a customer purchase by commercial_id, in full: each line with product and offer SKU, quantity, price, refunds and cancellations, plus shipments with carrier and tracking number. Use diagnose_order to explain what it waits for, search_orders to find ids. Not paged.',
  kind: 'read',
  group: 'orders',
  roles: ['operator', 'seller'],
  cost: 2,
  inputSchema: input,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    checkTarget(conn, args);
    const orders = await fetchOrders(ctx, conn, args);
    const summaries = orders.map(orderRow);
    const lines = orders.flatMap(orderLineRows);
    const ids = summaries.map((o) => o.order_id).filter((x): x is string => x !== undefined);
    const shipments = args.include_shipments ? await fetchShipments(ctx, conn, ids) : undefined;
    const shipmentRows = shipments?.shipments.map(shipmentRow) ?? [];
    // Personal data only when this connection's configuration turns it on (ADR-0013).
    const customers = conn.customerData === true ? orders.map(customerRow) : undefined;
    const notes: string[] = [];
    if (shipments?.unavailable)
      notes.push(
        'Shipments could not be read (the shipments API is not enabled on this instance or not allowed for this credential).',
      );
    if (shipments?.more)
      notes.push(
        'More shipments exist than one page shows; use list_shipments with order_ids to page through them.',
      );
    if (args.commercial_id !== undefined && orders.length > 1)
      notes.push(
        `This customer purchase was split into ${orders.length} seller orders; each has its own state.`,
      );
    return shapeResult(ctx, {
      summary: `${orders.length} order(s), ${lines.length} line(s)${shipments === undefined || shipments.unavailable ? '' : `, ${shipmentRows.length} shipment(s)`} on ${where(conn)}.`,
      notes,
      format: args.format,
      blocks: [
        {
          source: 'orders',
          rows: summaries,
          columns: [...ORDER_COLUMNS, 'customer_debited', 'shipping_deadline', 'has_incident'],
        },
        { source: 'order lines', rows: lines, columns: ORDER_LINE_COLUMNS },
        { source: 'shipments', rows: shipmentRows, columns: SHIPMENT_COLUMNS },
        ...(customers === undefined
          ? []
          : [{ source: 'customers', rows: customers, columns: CUSTOMER_COLUMNS }]),
      ],
      structured: {
        connection: conn.name,
        orders: summaries,
        lines,
        customerData: customers === undefined ? 'hidden' : 'shown',
        ...(customers === undefined ? {} : { customers }),
        ...(shipments === undefined
          ? {}
          : { shipments: shipmentRows, shipmentsAvailable: !shipments.unavailable }),
      },
    });
  },
});
