// SPDX-License-Identifier: Apache-2.0
// confirm_order_shipment (OR24, ADR-0024): tells Mirakl the order has left. The order must be in SHIPPING; Mirakl moves
// it to SHIPPED. Planned from the order as it is now (OR11), sent once after a person approves, then read back.
import { z } from 'zod';
import type { ToolContext } from '../../context.ts';
import { ErrorCode, MbError } from '../../errors.ts';
import { orderRow } from '../../mirakl/normalize.ts';
import { CONFIRM_SHIPMENT } from '../../mirakl/operations.ts';
import { defineWriteTool, type ToolDefinition } from '../../tool.ts';
import { APPROVAL_SENTENCE, approvalIdArg, EXPERIMENTAL_PREFIX } from '../../writes/common.ts';
import type { WritePlan } from '../../writes/types.ts';
import { assertShopGranted, connectionArg, orderIdArg, resolveConnection } from '../common.ts';
import { fetchOrders } from '../orders/fetch.ts';

const ROLES = ['operator', 'seller'] as const;

const input = z.object({
  connection: connectionArg,
  order_id: orderIdArg
    .unwrap()
    .describe('The order to confirm as shipped (one seller order, e.g. ORD-1001-A).'),
  approval_id: approvalIdArg,
});

/** The order as it is now: one OR11 request; refuses an order outside the grant or not in SHIPPING. */
async function currentOrder(ctx: ToolContext, args: z.infer<typeof input>) {
  const conn = resolveConnection(ctx, args, ROLES);
  const [order] = await fetchOrders(ctx, conn, { order_id: args.order_id });
  const row = orderRow(order);
  assertShopGranted(conn, row.shop_id, 'order');
  return { conn, row };
}

export const confirmOrderShipment: ToolDefinition = defineWriteTool({
  name: 'confirm_order_shipment',
  title: 'Confirm an order shipped',
  description: `${EXPERIMENTAL_PREFIX} Confirm the shipment of one order in SHIPPING once the parcel has left (Mirakl OR24): Mirakl marks it SHIPPED and tells the customer. get_order shows whether the order is in SHIPPING. ${APPROVAL_SENTENCE} Up to 3 Mirakl requests: read the order, the write, read it back.`,
  kind: 'write',
  shopScope: 'check',
  roles: ROLES,
  cost: 3,
  inputSchema: input,
  write: {
    experimental: true,
    planCost: 1,
    readBackCost: 1,
    plan: async (args, ctx): Promise<WritePlan> => {
      const { conn, row } = await currentOrder(ctx, args);
      if (row.state !== 'SHIPPING') {
        throw new MbError(
          ErrorCode.InputInvalid,
          `Order ${args.order_id} is not waiting for shipment, so its shipment cannot be confirmed; nothing was sent.`,
          {
            hint: 'Only an order in SHIPPING can be confirmed as shipped. get_order shows its state; diagnose_order explains what it waits for.',
            details: { state: row.state ?? null },
          },
        );
      }
      return {
        connection: conn,
        operation: CONFIRM_SHIPMENT,
        request: { path: { order_id: args.order_id } },
        summary: `Confirm that order ${args.order_id} has shipped (connection "${conn.name}").`,
        changes: [
          { label: 'Shop', before: row.shop_name ?? null },
          { label: 'Order state', before: row.state ?? null, after: 'SHIPPED' },
        ],
        notes: ['Mirakl notifies the customer that the order has shipped. This cannot be undone here.'],
        targets: [args.order_id],
      };
    },
    readBack: async (plan, _response, ctx) => {
      const [order] = await fetchOrders(ctx, plan.connection, { order_id: plan.targets[0] ?? '' });
      return [{ label: 'Order state', after: orderRow(order).state ?? null }];
    },
  },
});
