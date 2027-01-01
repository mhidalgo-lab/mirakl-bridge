// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import {
  arr,
  CUSTOMER_COLUMNS,
  customerRow,
  ORDER_COLUMNS,
  ORDER_LINE_COLUMNS,
  obj,
  orderLineRows,
  orderRow,
  SHIPMENT_COLUMNS,
  shipmentRow,
} from '../../mirakl/normalize.ts';
import {
  CANCELLATION_COLUMNS,
  CUSTOM_FIELD_COLUMNS,
  CUSTOMER_TEXT_HIDDEN,
  CUSTOMER_TEXT_NOTE,
  cancellationRows,
  customFieldRows,
  DOCUMENT_COLUMNS,
  documentRow,
  INCIDENT_COLUMNS,
  incidentRows,
  REFUND_COLUMNS,
  RETURN_COLUMNS,
  refundRows,
  returnRow,
} from '../../mirakl/order-details.ts';
import { linkParts } from '../../output/links.ts';
import { shapeResult } from '../../output/result.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  commercialIdArg,
  connectionArg,
  formatArg,
  mayRead,
  notEnabledNote,
  orderIdArg,
  resolveConnection,
  shopAllowlist,
  where,
} from '../common.ts';
import { getOrderOutput } from '../output-schemas.ts';
import {
  checkTarget,
  fetchFieldDefinitions,
  fetchOrderDocuments,
  fetchOrders,
  fetchReturns,
  fetchShipments,
} from './fetch.ts';

const input = z.object({
  connection: connectionArg,
  order_id: orderIdArg,
  commercial_id: commercialIdArg,
  include_shipments: z
    .boolean()
    .default(true)
    .describe('Also read the shipments of the order(s) (one more request).'),
  include_documents: z
    .boolean()
    .default(false)
    .describe('Also list the order documents: metadata only, never the files (one more request).'),
  include_returns: z
    .boolean()
    .default(false)
    .describe('Also read the order returns, where the instance has the returns API (one more request).'),
  format: formatArg,
});

export const getOrder: ToolDefinition = defineTool({
  name: 'get_order',
  title: 'Get an order with lines',
  description:
    'Get one order by order_id, or every seller order of a customer purchase by commercial_id, in full: lines with SKUs, quantity and price, open incidents, refunds, cancellations, custom fields decoded to labels, shipments with tracking; optionally document metadata and returns. Use diagnose_order to explain what it waits for, search_orders to find ids. Not paged. Cold call: up to 5 Mirakl requests.',
  kind: 'read',
  group: 'orders',
  shopScope: 'check',
  roles: ['operator', 'seller'],
  cost: 5,
  inputSchema: input,
  outputSchema: getOrderOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    checkTarget(conn, args);
    const orders = await fetchOrders(ctx, conn, args);
    const summaries = orders.map(orderRow);
    const lines = orders.flatMap(orderLineRows);
    const ids = summaries.map((o) => o.order_id).filter((x): x is string => x !== undefined);
    const shipments = args.include_shipments ? await fetchShipments(ctx, conn, ids) : undefined;
    // With a shop allowlist, only shipments of the orders shown are kept (fail closed).
    const scoped = shopAllowlist(conn) !== undefined;
    const shipmentRows = (shipments?.shipments.map(shipmentRow) ?? []).filter(
      (s) => !scoped || (s.order_id !== undefined && ids.includes(s.order_id)),
    );
    // Personal data only when this connection's configuration turns it on (ADR-0013).
    const documents = args.include_documents ? await fetchOrderDocuments(ctx, conn, ids) : undefined;
    const documentRows = documents?.documents.map((d) => documentRow(d, conn.customerData === true)) ?? [];
    const hasFields = orders.some((o) => {
      const r = obj(o);
      return (
        arr(r['order_additional_fields']).length > 0 ||
        arr(r['order_lines']).some((l) => arr(obj(l)['order_line_additional_fields']).length > 0)
      );
    });
    // Definitions are read only when some order carries custom fields; they are cached per credential.
    const definitions = hasFields ? await fetchFieldDefinitions(ctx, conn) : undefined;
    const fields = hasFields ? orders.flatMap((o) => customFieldRows(o, definitions?.definitions ?? [])) : [];
    const commercialIds = [
      ...new Set(summaries.map((o) => o.commercial_id).filter((x): x is string => x !== undefined)),
    ];
    // Returns are read through list_returns' API: only for a caller who holds that tool.
    const returnsGranted = mayRead(ctx, 'list_returns');
    const returns =
      args.include_returns && returnsGranted && commercialIds.length > 0
        ? await fetchReturns(ctx, conn, { order_commercial_id: commercialIds.slice(0, 20) })
        : undefined;
    const returnRows =
      returns?.returns
        .map((x) => returnRow(x, conn.customerData === true))
        .filter((r) => (r.order_id === undefined ? !scoped : ids.includes(r.order_id))) ?? [];
    const incidents = orders.flatMap(incidentRows);
    const refunds = orders.flatMap(refundRows);
    const cancellations = orders.flatMap(cancellationRows);
    const customers = conn.customerData === true ? orders.map(customerRow) : undefined;
    const notes: string[] = [];
    if (shipments?.unavailable) notes.push(notEnabledNote('Shipments'));
    if (shipments?.more)
      notes.push(
        'More shipments exist than one page shows; use list_shipments with order_ids to page through them.',
      );
    if (documents?.unavailable) notes.push(notEnabledNote('Order documents'));
    if (definitions?.unavailable)
      notes.push(`${notEnabledNote('Custom field definitions')} Fields are shown by code, without labels.`);
    if (args.include_returns && !returnsGranted)
      notes.push('Returns were not read: this connection does not grant list_returns.');
    else if (args.include_returns && commercialIds.length === 0)
      notes.push('Returns were not looked up: no order carries a commercial id to search them by.');
    if (returns?.unavailable) notes.push(notEnabledNote('Returns'));
    if (
      returnRows.some((r) => r.description === CUSTOMER_TEXT_HIDDEN) ||
      documentRows.some((d) => d.file_name === CUSTOMER_TEXT_HIDDEN)
    )
      notes.push(CUSTOMER_TEXT_NOTE);
    if (returns?.nextToken !== undefined)
      notes.push(
        'More returns exist than one page shows; use list_returns with commercial_id to page through them.',
      );
    if (incidents.length > 0)
      notes.push(
        'Decode incident, refund and cancellation reason codes with list_reference_data kind "reasons".',
      );
    if (scoped && args.commercial_id !== undefined)
      notes.push('Only the seller orders of the shops this grant allows are shown.');
    if (args.commercial_id !== undefined && orders.length > 1)
      notes.push(
        `This customer purchase was split into ${orders.length} seller orders; each has its own state.`,
      );
    const links = linkParts(conn, 'order', ids);
    notes.push(...links.notes);
    return shapeResult(ctx, {
      summary: `${orders.length} order(s), ${lines.length} line(s)${shipments === undefined || shipments.unavailable ? '' : `, ${shipmentRows.length} shipment(s)`}${incidents.length > 0 ? `, ${incidents.length} open incident(s)` : ''}${refunds.length > 0 ? `, ${refunds.length} refund(s)` : ''}${cancellations.length > 0 ? `, ${cancellations.length} cancellation(s)` : ''}${documents === undefined || documents.unavailable ? '' : `, ${documentRows.length} document(s)`}${returns === undefined || returns.unavailable ? '' : `, ${returnRows.length} return(s)`} on ${where(conn)}.`,
      notes,
      format: args.format,
      blocks: [
        {
          source: 'orders',
          rows: summaries,
          columns: [...ORDER_COLUMNS, 'customer_debited', 'shipping_deadline', 'has_incident'],
        },
        { source: 'order lines', rows: lines, columns: ORDER_LINE_COLUMNS },
        { source: 'open incidents', rows: incidents, columns: INCIDENT_COLUMNS },
        { source: 'refunds', rows: refunds, columns: REFUND_COLUMNS },
        { source: 'cancellations', rows: cancellations, columns: CANCELLATION_COLUMNS },
        { source: 'custom fields', rows: fields, columns: CUSTOM_FIELD_COLUMNS },
        { source: 'shipments', rows: shipmentRows, columns: SHIPMENT_COLUMNS },
        { source: 'documents', rows: documentRows, columns: DOCUMENT_COLUMNS },
        { source: 'returns', rows: returnRows, columns: RETURN_COLUMNS },
        ...(customers === undefined
          ? []
          : [{ source: 'customers', rows: customers, columns: CUSTOMER_COLUMNS }]),
        ...links.blocks,
      ],
      structured: {
        connection: conn.name,
        orders: summaries,
        lines,
        incidents,
        refunds,
        cancellations,
        customFields: fields,
        customerData: customers === undefined ? 'hidden' : 'shown',
        ...(customers === undefined ? {} : { customers }),
        ...(shipments === undefined
          ? {}
          : { shipments: shipmentRows, shipmentsAvailable: !shipments.unavailable }),
        ...(documents === undefined
          ? {}
          : { documents: documentRows, documentsAvailable: !documents.unavailable }),
        ...(returns === undefined ? {} : { returns: returnRows, returnsAvailable: !returns.unavailable }),
        ...links.structured,
      },
    });
  },
});
