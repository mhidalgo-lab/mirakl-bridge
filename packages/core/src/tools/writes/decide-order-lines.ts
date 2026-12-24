// SPDX-License-Identifier: Apache-2.0
// decide_order_lines (OR21, ADR-0024): accepts or refuses the lines of an order waiting for acceptance. Mirakl needs a
// decision for every line, so the plan refuses a decision that does not cover each line exactly once. Refusing a line
// cancels it and tells the customer, so a refusal needs its own confirmation. Planned from the order as it is now
// (OR11), sent once after a person approves, then read back.
import { z } from 'zod';
import type { ToolContext } from '../../context.ts';
import { ErrorCode, MbError } from '../../errors.ts';
import { orderLineRows, orderRow } from '../../mirakl/normalize.ts';
import { ACCEPT_ORDER_LINES } from '../../mirakl/operations.ts';
import { defineWriteTool, type ToolDefinition } from '../../tool.ts';
import { APPROVAL_SENTENCE, approvalIdArg, EXPERIMENTAL_PREFIX } from '../../writes/common.ts';
import type { PreviewChange, WritePlan } from '../../writes/types.ts';
import { assertShopGranted, connectionArg, lineIdArg, orderIdArg, resolveConnection } from '../common.ts';
import { fetchOrderById } from '../orders/fetch.ts';

const ROLES = ['operator', 'seller'] as const;
/** Most lines one call decides one by one. */
const MAX_LINES = 50;

const input = z.object({
  connection: connectionArg,
  order_id: orderIdArg
    .unwrap()
    .describe('The order waiting for acceptance (one seller order, e.g. ORD-1003-A).'),
  accept_all: z
    .boolean()
    .optional()
    .describe('Accept every line of the order. Give exactly one of accept_all, refuse_all, lines.'),
  refuse_all: z
    .boolean()
    .optional()
    .describe(
      'Refuse every line of the order (cancels it). Give exactly one of accept_all, refuse_all, lines.',
    ),
  lines: z
    .array(
      z.object({
        line_id: lineIdArg,
        accepted: z.boolean().describe('true accepts the line, false refuses it.'),
      }),
    )
    .min(1)
    .max(MAX_LINES)
    .optional()
    .describe(
      `One decision for every line of the order, up to ${MAX_LINES}. Give exactly one of accept_all, refuse_all, lines.`,
    ),
  approval_id: approvalIdArg,
});

const invalid = (message: string, hint: string, details?: Record<string, unknown>): MbError =>
  new MbError(ErrorCode.InputInvalid, message, { hint, ...(details === undefined ? {} : { details }) });

/** The order as it is now: one OR11 request; refuses an order outside the grant. */
async function currentOrder(ctx: ToolContext, args: z.infer<typeof input>) {
  const conn = resolveConnection(ctx, args, ROLES);
  const order = await fetchOrderById(ctx, conn, args.order_id);
  const row = orderRow(order);
  assertShopGranted(conn, row.shop_id, 'order');
  return { conn, row, lines: orderLineRows(order) };
}

/** Which form was given: exactly one of the three. */
function form(args: z.infer<typeof input>): 'accept_all' | 'refuse_all' | 'lines' {
  const given = [
    args.accept_all === true ? 'accept_all' : undefined,
    args.refuse_all === true ? 'refuse_all' : undefined,
    args.lines === undefined ? undefined : 'lines',
  ].filter((x): x is 'accept_all' | 'refuse_all' | 'lines' => x !== undefined);
  const [only] = given;
  if (given.length !== 1 || only === undefined || args.accept_all === false || args.refuse_all === false) {
    throw invalid(
      'Give exactly one of accept_all: true, refuse_all: true, or lines.',
      'Mirakl needs a decision for every line of the order: accept_all or refuse_all decide them all, lines decides each one.',
    );
  }
  return only;
}

export const decideOrderLines: ToolDefinition = defineWriteTool({
  name: 'decide_order_lines',
  title: 'Accept or refuse order lines',
  description: `${EXPERIMENTAL_PREFIX} Accept or refuse the lines of one order waiting for acceptance (Mirakl OR21). Mirakl needs a decision for every line: accept_all, refuse_all, or lines with one decision per line. Refusing a line cancels it and the customer is told; that cannot be undone and needs its own confirmation. get_order shows the lines. ${APPROVAL_SENTENCE} Up to 3 Mirakl requests: read the order, the write, read it back.`,
  kind: 'destructive',
  shopScope: 'check',
  roles: ROLES,
  cost: 3,
  inputSchema: input,
  write: {
    experimental: true,
    planCost: 1,
    readBackCost: 1,
    plan: async (args, ctx): Promise<WritePlan> => {
      const which = form(args);
      const { conn, row, lines } = await currentOrder(ctx, args);
      if (row.state !== 'WAITING_ACCEPTANCE') {
        throw invalid(
          `Order ${args.order_id} is not waiting for acceptance, so its lines cannot be accepted or refused; nothing was sent.`,
          'Only an order in WAITING_ACCEPTANCE takes decisions on its lines. get_order shows its state.',
          { state: row.state ?? null },
        );
      }
      const ids = lines.map((l) => l.line_id);
      if (ids.length === 0 || ids.some((x) => x === undefined)) {
        throw invalid(
          `Order ${args.order_id} has no readable lines, so no decision can be planned; nothing was sent.`,
          'get_order shows the lines of the order.',
        );
      }
      let decisions: boolean[];
      if (which === 'lines') {
        const given = args.lines ?? [];
        const seen = new Set<string>();
        for (const d of given) {
          if (seen.has(d.line_id)) {
            throw invalid(
              `Line ${d.line_id} is decided more than once; nothing was sent.`,
              'Give one decision per line.',
            );
          }
          seen.add(d.line_id);
        }
        const unknown = given.filter((d) => !ids.includes(d.line_id));
        if (unknown.length > 0) {
          throw invalid(
            `${unknown.length} of the lines given (${unknown.map((d) => d.line_id).join(', ')}) are not lines of order ${args.order_id}; nothing was sent.`,
            'Use the line ids get_order shows for this order.',
          );
        }
        if (given.length !== ids.length) {
          throw invalid(
            `The decision covers ${given.length} line(s) but order ${args.order_id} has ${ids.length}; Mirakl needs a decision for every line, so nothing was sent.`,
            'Give one decision for every line of the order, or use accept_all or refuse_all.',
            { lines_in_order: ids.length, lines_decided: given.length },
          );
        }
        decisions = ids.map((x) => given.find((d) => d.line_id === x)?.accepted === true);
      } else {
        decisions = ids.map(() => which === 'accept_all');
      }
      const refused = decisions.filter((d) => !d).length;
      const changes: PreviewChange[] = lines.map((l, i) => ({
        label: `Line ${i + 1}`,
        // Quantity and state first: a long title is cut at the end and must not push them out of the preview.
        before: `quantity ${l.quantity ?? '?'}, ${l.state ?? 'unknown state'}: ${l.title ?? l.offer_sku ?? 'line'}`,
        after: decisions[i] === true ? 'accepted' : 'refused',
      }));
      return {
        connection: conn,
        operation: ACCEPT_ORDER_LINES,
        request: {
          path: { order_id: args.order_id },
          body: {
            kind: 'json',
            value: { order_lines: ids.map((x, i) => ({ id: x, accepted: decisions[i] === true })) },
          },
        },
        summary: `Decide the ${ids.length} line(s) of order ${args.order_id}: ${decisions.length - refused} accepted, ${refused} refused (connection "${conn.name}").`,
        changes: [{ label: 'Shop', before: row.shop_name ?? null }, ...changes],
        ...(refused > 0
          ? {
              confirmations: [
                {
                  key: 'confirm_refusals',
                  title: `Confirm that ${refused} line(s) of order ${args.order_id} are refused and cancelled`,
                },
              ],
            }
          : {}),
        notes: [
          'Mirakl needs a decision for every line of the order, so every line is decided in this one request.',
          ...(refused > 0
            ? ['Refused lines are cancelled and the customer is told. This cannot be undone here.']
            : []),
        ],
        targets: [args.order_id],
      };
    },
    readBack: async (plan, _response, ctx) => {
      const order = await fetchOrderById(ctx, plan.connection, plan.targets[0] ?? '');
      return orderLineRows(order).map((l, i) => ({
        label: `Line ${i + 1} state`,
        after: l.state ?? null,
      }));
    },
  },
});
