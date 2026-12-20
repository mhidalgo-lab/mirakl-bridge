// SPDX-License-Identifier: Apache-2.0
// open_order_incident (OR62) and close_order_incident (OR63), ADR-0024: raise or settle an incident on one order line,
// with a reason code from reference data (RE01, type INCIDENT_OPEN or INCIDENT_CLOSE). Planned from the order as it is
// now (OR11) and the reason list (RE01); an unknown reason code or a line in the wrong state is refused before anything
// is proposed. Sent once after a person approves, then read back.
import { z } from 'zod';
import type { ToolContext } from '../../context.ts';
import { ErrorCode, MbError } from '../../errors.ts';
import { callMirakl } from '../../mirakl/client.ts';
import { arr, label, obj, orderLineRows, orderRow, str } from '../../mirakl/normalize.ts';
import { CLOSE_INCIDENT, OPEN_INCIDENT, type Operation, REASONS } from '../../mirakl/operations.ts';
import { defineWriteTool, type ToolDefinition } from '../../tool.ts';
import { APPROVAL_SENTENCE, approvalIdArg, EXPERIMENTAL_PREFIX } from '../../writes/common.ts';
import type { WritePlan } from '../../writes/types.ts';
import { assertShopGranted, connectionArg, orderIdArg, resolveConnection } from '../common.ts';
import { fetchOrders } from '../orders/fetch.ts';

const ROLES = ['operator', 'seller'] as const;
const LINE_ID_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
const REASON_RE = /^[A-Za-z0-9_.:-]{1,100}$/;

/** States from which Mirakl does not take an incident: not shipped yet, or over without a delivery. */
const NO_INCIDENT_STATES: ReadonlySet<string> = new Set([
  'WAITING_ACCEPTANCE',
  'STAGING',
  'WAITING_DEBIT',
  'WAITING_DEBIT_PAYMENT',
  'SHIPPING',
  'REFUSED',
  'CANCELED',
]);

const baseInput = {
  connection: connectionArg,
  order_id: orderIdArg
    .unwrap()
    .describe('The order the line belongs to (one seller order, e.g. ORD-1004-A).'),
  line_id: z
    .string()
    .regex(LINE_ID_RE, 'line id: letters, digits, - _ . : only')
    .describe('The order line id, e.g. ORD-1004-A-1; get_order lists them.'),
  approval_id: approvalIdArg,
};

interface Kind {
  readonly name: string;
  readonly title: string;
  readonly operation: Operation;
  readonly reasonType: 'INCIDENT_OPEN' | 'INCIDENT_CLOSE';
  readonly after: string;
  readonly verb: string;
  /** Refuses a line that is not in a state this change applies to. */
  readonly checkState: (state: string | undefined, line: string) => void;
}

/** The order as it is now (one OR11 request) and its line; refuses an order outside the grant or an unknown line. */
async function currentLine(
  ctx: ToolContext,
  args: { connection?: string | undefined; order_id: string; line_id: string },
) {
  const conn = resolveConnection(ctx, args, ROLES);
  const [order] = await fetchOrders(ctx, conn, { order_id: args.order_id });
  const row = orderRow(order);
  assertShopGranted(conn, row.shop_id, 'order');
  const line = orderLineRows(order).find((l) => l.line_id === args.line_id);
  if (line === undefined) {
    throw new MbError(
      ErrorCode.NotFound,
      `Order ${args.order_id} has no line ${args.line_id}; nothing was sent.`,
      {
        hint: 'get_order lists the lines of an order with their ids.',
      },
    );
  }
  return { conn, line };
}

function refuseState(message: string, state: string | undefined, hint: string): never {
  throw new MbError(ErrorCode.InputInvalid, message, { hint, details: { state: state ?? null } });
}

const OPEN: Kind = {
  name: 'open_order_incident',
  title: 'Open an incident on an order line',
  operation: OPEN_INCIDENT,
  reasonType: 'INCIDENT_OPEN',
  after: 'INCIDENT_OPEN',
  verb: 'Open an incident',
  checkState: (state, line) => {
    if (state === 'INCIDENT_OPEN')
      refuseState(
        `Line ${line} already has an open incident; nothing was sent.`,
        state,
        'Close it first with close_order_incident, or leave it.',
      );
    if (state === undefined || NO_INCIDENT_STATES.has(state))
      refuseState(
        `Line ${line} is not in a state that takes an incident; nothing was sent.`,
        state,
        'An incident applies to a line that was shipped or delivered. get_order shows the line state.',
      );
  },
};

const CLOSE: Kind = {
  name: 'close_order_incident',
  title: 'Close an incident on an order line',
  operation: CLOSE_INCIDENT,
  reasonType: 'INCIDENT_CLOSE',
  after: 'INCIDENT_CLOSED',
  verb: 'Close the incident',
  checkState: (state, line) => {
    if (state !== 'INCIDENT_OPEN')
      refuseState(
        `Line ${line} has no open incident to close; nothing was sent.`,
        state,
        'Only a line in INCIDENT_OPEN can have its incident closed. get_order shows the line state.',
      );
  },
};

function makeTool(kind: Kind, description: string): ToolDefinition {
  const input = z.object({
    ...baseInput,
    reason_code: z
      .string()
      .regex(REASON_RE, 'reason code: letters, digits, - _ . : only')
      .describe(`A ${kind.reasonType} reason code; list_reference_data kind reasons lists them.`),
  });
  return defineWriteTool({
    name: kind.name,
    title: kind.title,
    description,
    kind: 'write',
    shopScope: 'check',
    roles: ROLES,
    cost: 4,
    inputSchema: input,
    write: {
      experimental: true,
      planCost: 2,
      readBackCost: 1,
      plan: async (args, ctx): Promise<WritePlan> => {
        const { conn, line } = await currentLine(ctx, args);
        kind.checkState(line.state, args.line_id);
        const { data } = await callMirakl(ctx, conn, REASONS);
        const reason = arr(obj(data)['reasons'])
          .map(obj)
          .find((r) => str(r['code']) === args.reason_code && str(r['type']) === kind.reasonType);
        if (reason === undefined) {
          throw new MbError(
            ErrorCode.InputInvalid,
            `The reason code is not an ${kind.reasonType} reason on this instance; nothing was sent.`,
            {
              hint:
                'list_reference_data with kind reasons lists the codes; use one of type ' +
                kind.reasonType +
                '.',
            },
          );
        }
        return {
          connection: conn,
          operation: kind.operation,
          request: {
            path: { order_id: args.order_id, line_id: args.line_id },
            body: { kind: 'json', value: { reason_code: args.reason_code } },
          },
          summary: `${kind.verb} on line ${args.line_id} of order ${args.order_id} (connection "${conn.name}").`,
          changes: [
            { label: 'Line state', before: line.state ?? null, after: kind.after },
            { label: 'Reason code', after: args.reason_code },
            { label: 'Reason', after: label(reason) ?? null },
          ],
          notes: ['Mirakl records the incident and notifies the other party. This cannot be undone here.'],
          targets: [args.order_id, args.line_id],
        };
      },
      readBack: async (plan, _response, ctx) => {
        const [order] = await fetchOrders(ctx, plan.connection, { order_id: plan.targets[0] ?? '' });
        const line = orderLineRows(order).find((l) => l.line_id === plan.targets[1]);
        return [{ label: 'Line state', after: line?.state ?? null }];
      },
    },
  });
}

export const openOrderIncident: ToolDefinition = makeTool(
  OPEN,
  `${EXPERIMENTAL_PREFIX} Raise a problem report (Mirakl OR62) on one shipped or delivered order line, e.g. damaged goods, with an INCIDENT_OPEN reason code from list_reference_data (kind reasons). ${APPROVAL_SENTENCE} Up to 4 Mirakl requests: order, reasons, write, read back.`,
);

export const closeOrderIncident: ToolDefinition = makeTool(
  CLOSE,
  `${EXPERIMENTAL_PREFIX} Settle a dispute (Mirakl OR63): close the incident of a line in INCIDENT_OPEN, giving a closing code (list_reference_data). ${APPROVAL_SENTENCE} At most 4 requests.`,
);
