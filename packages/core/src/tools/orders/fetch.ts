// SPDX-License-Identifier: Apache-2.0
// Reads shared by get_order and diagnose_order: the orders behind one order id or one commercial id (OR11), and
// their shipments (ST11), documents (OR72), custom field definitions (AF01) and returns (RT11). Each function makes exactly one upstream request per page it reads.
import type { ToolContext } from '../../context.ts';
import { ErrorCode, isMbError, MbError } from '../../errors.ts';
import { callMirakl } from '../../mirakl/client.ts';
import type { Connection } from '../../mirakl/connection.ts';
import { arr, obj, orderRow, str } from '../../mirakl/normalize.ts';
import { ADDITIONAL_FIELDS, ORDER_DOCUMENTS, ORDERS, RETURNS, SHIPMENTS } from '../../mirakl/operations.ts';
import { type FieldDefinition, fieldDefinitionRow } from '../../mirakl/order-details.ts';
import { assertShopGranted, keepGrantedRows, operatorOnly, shopAllowlist } from '../common.ts';

export interface OrderTarget {
  readonly order_id?: string | undefined;
  readonly commercial_id?: string | undefined;
}

/** Exactly one of order_id and commercial_id. */
export function checkTarget(conn: Connection, target: OrderTarget): void {
  if ((target.order_id === undefined) === (target.commercial_id === undefined)) {
    throw new MbError(ErrorCode.InputInvalid, 'Give exactly one of order_id and commercial_id.', {
      hint: "order_id is one seller's order (e.g. ORD-1001-A); commercial_id is the customer's whole order (e.g. ORD-1001). search_orders finds both.",
    });
  }
  operatorOnly(conn, target as Record<string, unknown>, ['commercial_id']);
}

/**
 * The orders of one order id or commercial id (a commercial order has one Mirakl order per seller). With a shop
 * allowlist on the connection only the orders of granted shops are returned (a commercial order may span shops); when
 * none is, the answer is the same "not found among the shops this grant allows" whether the order exists or not, and
 * nothing of the response is used.
 */
export async function fetchOrders(
  ctx: ToolContext,
  conn: Connection,
  target: OrderTarget,
): Promise<unknown[]> {
  const { data } = await callMirakl(ctx, conn, ORDERS, {
    query: {
      ...(target.order_id === undefined ? {} : { order_ids: [target.order_id] }),
      ...(target.commercial_id === undefined ? {} : { commercial_ids: [target.commercial_id] }),
      max: 100,
    },
  });
  const all = arr(obj(data)['orders']);
  const orders = keepGrantedRows(conn, all, (o) => orderRow(o).shop_id).rows;
  if (orders.length === 0 && shopAllowlist(conn) !== undefined) assertShopGranted(conn, undefined, 'order');
  if (orders.length === 0) {
    throw new MbError(
      ErrorCode.NotFound,
      `No order found for this ${target.order_id === undefined ? 'commercial id' : 'order id'} on connection "${conn.name}".`,
      {
        hint:
          target.order_id === undefined
            ? 'Check the commercial id, or search by date or shop with search_orders.'
            : 'Order ids carry a seller suffix (e.g. ORD-1001-A); the customer-facing number is usually the commercial id. Try commercial_id, or search_orders. A seller credential only sees its own orders.',
      },
    );
  }
  return orders;
}

export interface ShipmentsRead {
  readonly shipments: unknown[];
  /** true when the shipments API refused (not enabled on the instance, or not allowed for the credential). */
  readonly unavailable: boolean;
  readonly more: boolean;
}

/**
 * Shipments of the given orders (one page of up to 100). Instances without multi-shipment answer 404 or 403 here: that
 * is reported as "unavailable" rather than failing the whole call.
 */
export async function fetchShipments(
  ctx: ToolContext,
  conn: Connection,
  orderIds: readonly string[],
): Promise<ShipmentsRead> {
  if (orderIds.length === 0) return { shipments: [], unavailable: false, more: false };
  try {
    const { data } = await callMirakl(ctx, conn, SHIPMENTS, {
      query: { order_id: orderIds.slice(0, 100), limit: 100 },
    });
    const body = obj(data);
    return {
      shipments: arr(body['data']),
      unavailable: false,
      more: str(body['next_page_token']) !== undefined,
    };
  } catch (error) {
    if (
      isMbError(error) &&
      (error.code === ErrorCode.NotFound || error.code === ErrorCode.UpstreamForbidden)
    ) {
      return { shipments: [], unavailable: true, more: false };
    }
    throw error;
  }
}

/** Instances without an optional API (or credentials not allowed to use it) answer 404 or 403: that is "unavailable". */
async function optional<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (isMbError(error) && (error.code === ErrorCode.NotFound || error.code === ErrorCode.UpstreamForbidden))
      return undefined;
    throw error;
  }
}

export interface DocumentsRead {
  readonly documents: unknown[];
  readonly unavailable: boolean;
}

/** Order documents (OR72), metadata only: one request for up to 100 orders. */
export async function fetchOrderDocuments(
  ctx: ToolContext,
  conn: Connection,
  orderIds: readonly string[],
): Promise<DocumentsRead> {
  if (orderIds.length === 0) return { documents: [], unavailable: false };
  const data = await optional(
    async () =>
      (await callMirakl(ctx, conn, ORDER_DOCUMENTS, { query: { order_ids: orderIds.slice(0, 100) } })).data,
  );
  return data === undefined
    ? { documents: [], unavailable: true }
    : { documents: arr(obj(data)['order_documents']), unavailable: false };
}

export interface DefinitionsRead {
  readonly definitions: readonly FieldDefinition[];
  readonly unavailable: boolean;
  readonly cached: boolean;
}

/**
 * Custom field definitions (AF01), cached per credential in the same entry list_reference_data uses for
 * `additional_fields`, so either tool warms the other.
 */
export async function fetchFieldDefinitions(ctx: ToolContext, conn: Connection): Promise<DefinitionsRead> {
  const cacheKey = `reference|${conn.credentialId}|additional_fields|${conn.locale ?? ''}`;
  // With the query cache on, it is the one cache of this data (ADR-0025).
  const metadata = ctx.cacheUse === undefined ? ctx.services.metadataCache : undefined;
  const hit = metadata?.get(cacheKey) as FieldDefinition[] | undefined;
  if (hit !== undefined) return { definitions: hit, unavailable: false, cached: true };
  const answer = await optional(() => callMirakl(ctx, conn, ADDITIONAL_FIELDS));
  if (answer === undefined) return { definitions: [], unavailable: true, cached: false };
  const rows = arr(obj(answer.data)['additional_fields']).map((r) => fieldDefinitionRow(obj(r)));
  metadata?.set(cacheKey, rows);
  return { definitions: rows, unavailable: false, cached: answer.attempts === 0 };
}

export interface ReturnsRead {
  readonly returns: unknown[];
  readonly unavailable: boolean;
  readonly nextToken: string | undefined;
}

/** One page of returns (RT11). `unavailable` when the instance has no returns API or the credential may not use it. */
export async function fetchReturns(
  ctx: ToolContext,
  conn: Connection,
  query: Record<string, string | readonly string[] | undefined>,
): Promise<ReturnsRead> {
  const data = await optional(async () => (await callMirakl(ctx, conn, RETURNS, { query })).data);
  if (data === undefined) return { returns: [], unavailable: true, nextToken: undefined };
  const body = obj(data);
  return { returns: arr(body['data']), unavailable: false, nextToken: str(body['next_page_token']) };
}

/**
 * Exactly the order with this id, for a write (ADR-0024): the state checks of a write must be made on the order the
 * caller named, never on another row of the answer.
 */
export async function fetchOrderById(ctx: ToolContext, conn: Connection, orderId: string): Promise<unknown> {
  const rows = await fetchOrders(ctx, conn, { order_id: orderId });
  const order = rows.find((o) => obj(o)['order_id'] === orderId);
  if (order === undefined) {
    throw new MbError(ErrorCode.NotFound, `No order found for this order id on connection "${conn.name}".`, {
      hint: 'get_order looks the order up by order id or commercial id.',
    });
  }
  return order;
}
