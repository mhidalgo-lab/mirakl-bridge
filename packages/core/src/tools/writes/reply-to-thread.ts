// SPDX-License-Identifier: Apache-2.0
// reply_to_thread (M12, ADR-0024): posts one message in a thread. The reply text is the caller's own and is shown to
// the approving person verbatim; the thread (topic, participants) is read first and its shops checked. A reply to a
// customer needs the connection's customer-data switch. No attachments in this version.
import { z } from 'zod';
import { ErrorCode, isMbError, MbError } from '../../errors.ts';
import { callMirakl } from '../../mirakl/client.ts';
import { arr, obj } from '../../mirakl/normalize.ts';
import { REPLY_TO_THREAD, THREAD } from '../../mirakl/operations.ts';
import { neutralise } from '../../output/envelope.ts';
import { cleanText } from '../../output/text.ts';
import { defineWriteTool, type ToolDefinition } from '../../tool.ts';
import { APPROVAL_SENTENCE, approvalIdArg, EXPERIMENTAL_PREFIX } from '../../writes/common.ts';
import type { PreviewChange, WritePlan } from '../../writes/types.ts';
import { assertShopGranted, connectionArg, resolveConnection, where } from '../common.ts';
import { party, partyText, THREAD_ID_RE, threadShops, topicFor } from '../messages/threads.ts';

const ROLES = ['operator', 'seller'] as const;
/** Longest reply, in characters (the preview shows it whole). */
export const MAX_REPLY_CHARS = 5_000;
const RECIPIENT_TYPES = ['OPERATOR', 'SHOP', 'CUSTOMER'] as const;

const input = z.object({
  connection: connectionArg,
  thread_id: z
    .string()
    .regex(THREAD_ID_RE, 'thread id: letters, digits and - only, up to 64 characters')
    .describe('Thread id as returned by list_threads.'),
  body: z
    .string()
    .min(1)
    .max(MAX_REPLY_CHARS)
    .refine((s) => s.trim() !== '', 'the reply cannot be blank')
    // Sent exactly as the person saw it in the approval: nothing the preview would strip or rewrite.
    .refine(
      (s) => neutralise(cleanText(s)) === s,
      'plain text only: line breaks as \n, no control, bidirectional or zero-width characters, no untrusted-data markers',
    )
    .describe('The exact reply text, sent as written (1 to 5000 characters).'),
  to: z
    .array(z.enum(RECIPIENT_TYPES))
    .min(1)
    .max(RECIPIENT_TYPES.length)
    .describe('Who receives the reply: OPERATOR, SHOP and/or CUSTOMER.'),
  approval_id: approvalIdArg,
});

export const replyToThread: ToolDefinition = defineWriteTool({
  name: 'reply_to_thread',
  title: 'Reply in a message thread',
  description: `${EXPERIMENTAL_PREFIX} Post one reply in a message thread (Mirakl M12) to the given recipient types; the approver sees your text verbatim. Replying to a CUSTOMER needs customer data on for the connection. No attachments. get_thread shows the thread first. ${APPROVAL_SENTENCE} Up to 2 Mirakl requests: read the thread, the write.`,
  kind: 'write',
  shopScope: 'check',
  roles: ROLES,
  cost: 2,
  inputSchema: input,
  write: {
    experimental: true,
    planCost: 1,
    plan: async (args, ctx): Promise<WritePlan> => {
      const conn = resolveConnection(ctx, args, ROLES);
      const to = [...new Set(args.to)];
      if (to.includes('CUSTOMER') && conn.customerData !== true) {
        throw new MbError(
          ErrorCode.InputInvalid,
          `Customer data is off on connection "${conn.name}", so a reply to a customer cannot be sent; nothing was sent.`,
          {
            hint: 'Customer messages are customer data (ADR-0013): turn customer data on for this connection, or reply to the OPERATOR or SHOP only.',
          },
        );
      }
      let data: unknown;
      try {
        ({ data } = await callMirakl(ctx, conn, THREAD, { path: { thread: args.thread_id } }));
      } catch (error) {
        if (isMbError(error) && error.code === ErrorCode.NotFound) {
          assertShopGranted(conn, undefined, 'message thread');
          throw new MbError(ErrorCode.NotFound, `No message thread ${args.thread_id} on ${where(conn)}.`, {
            hint: 'Use list_threads to find thread ids; a seller credential sees only its own shop threads.',
          });
        }
        throw error;
      }
      const t = obj(data);
      const shops = threadShops(t);
      if (shops.length === 0) assertShopGranted(conn, undefined, 'message thread');
      for (const id of shops) assertShopGranted(conn, id, 'message thread');
      const people = arr(t['current_participants'])
        .map((p) => partyText(party(p, conn)))
        .filter((x): x is string => x !== undefined)
        .join('; ');
      const changes: PreviewChange[] = [
        { label: 'Thread topic', before: topicFor(t, conn).value ?? null },
        { label: 'Thread participants', before: people === '' ? null : people },
        { label: 'Recipients', after: to.join(', ') },
        { label: 'Reply text', after: args.body, verbatim: true },
      ];
      return {
        connection: conn,
        operation: REPLY_TO_THREAD,
        request: {
          path: { thread_id: args.thread_id },
          body: {
            kind: 'multipart',
            part: 'message_input',
            value: { body: args.body, to: to.map((type) => ({ type })) },
          },
        },
        summary: `Reply in thread ${args.thread_id} to ${to.join(', ')} (connection "${conn.name}").`,
        changes,
        notes: [
          'The reply is sent as written and cannot be edited or recalled here. No attachments are sent.',
        ],
        targets: [args.thread_id],
      };
    },
  },
});
