// SPDX-License-Identifier: Apache-2.0
// Reads shared by get_order and diagnose_order: the orders behind one order id or one commercial id (OR11), and
// their shipments (ST11). Each function makes exactly one upstream request per page it reads.
import type { ToolContext } from '../../context.ts';
import { ErrorCode, isMbError, MbError } from '../../errors.ts';
import { callMirakl } from '../../mirakl/client.ts';
import type { Connection } from '../../mirakl/connection.ts';
import { arr, obj, str } from '../../mirakl/normalize.ts';
import { ORDERS, SHIPMENTS } from '../../mirakl/operations.ts';
import { operatorOnly } from '../common.ts';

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

/** The orders of one order id or commercial id (a commercial order has one Mirakl order per seller). */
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
  const orders = arr(obj(data)['orders']);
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
