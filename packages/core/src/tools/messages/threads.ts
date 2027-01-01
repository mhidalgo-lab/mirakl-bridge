// SPDX-License-Identifier: Apache-2.0
// Message threads (M11, M10): conversations on orders, offers and between seller and operator. Message text, topics,
// names and attachment names are upstream strings and appear only inside enveloped blocks. Customer identity follows
// the customer-data switch (ADR-0013). Attachments are listed by name and size, never downloaded.
import { z } from 'zod';
import { ErrorCode, isMbError, MbError } from '../../errors.ts';
import { callMirakl } from '../../mirakl/client.ts';
import type { Connection } from '../../mirakl/connection.ts';
import { arr, num, obj, str } from '../../mirakl/normalize.ts';
import { THREAD, THREADS } from '../../mirakl/operations.ts';
import { CUSTOMER_TEXT_HIDDEN, CUSTOMER_TEXT_NOTE } from '../../mirakl/order-details.ts';
import { shapeResult } from '../../output/result.ts';
import { bindingHash, decodeCursor, encodeCursor } from '../../paging.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  assertShopGranted,
  connectionArg,
  cursorArg,
  dateTimeArg,
  formatArg,
  offerIdFilterArg,
  orderIdArg,
  refuseWhenShopScoped,
  resolveConnection,
  where,
} from '../common.ts';
import { getThreadOutput, listThreadsOutput } from '../output-schemas.ts';

const ENTITY_TYPES = {
  orders: 'MMP_ORDER',
  offers: 'MMP_OFFER',
  operator: 'SELLER_OPERATOR',
} as const;

/** Participant types whose names, ids and words are not customer data. Anything else, or no type, counts as a customer. */
const STAFF_TYPES: ReadonlySet<string> = new Set(['SHOP', 'OPERATOR']);
const isStaff = (type: string | undefined): boolean =>
  type !== undefined && STAFF_TYPES.has(type.toUpperCase());

export interface Party {
  readonly type: string | undefined;
  readonly id: string | undefined;
  readonly name: string | undefined;
  /** Whether this party's identity and words may be shown on this connection. */
  readonly visible: boolean;
}

/**
 * A participant or sender. Unless this connection turns customer data on, only a known SHOP or OPERATOR shows its name
 * and id; a customer, a missing type and an unknown type fail closed (ADR-0013).
 */
export function party(value: unknown, conn: Connection): Party {
  const p = obj(value);
  const type = str(p['type']);
  const rawId = p['id'];
  const id = typeof rawId === 'string' || typeof rawId === 'number' ? String(rawId) : undefined;
  const visible = conn.customerData === true || isStaff(type);
  if (!visible) return { type, id: undefined, name: CUSTOMER_TEXT_HIDDEN, visible };
  return { type, id, name: str(p['display_name']), visible };
}

export const partyText = (p: Party): string | undefined => {
  if (p.name === undefined && p.id === undefined) return undefined;
  return p.id === undefined ? p.name : `${p.name ?? ''} (${p.id})`.trim();
};

/** The topic is free text a customer may have typed: shown only when every participant is known staff. */
export function topicFor(
  t: Record<string, unknown>,
  conn: Connection,
): { value: string | undefined; hidden: boolean } {
  const topic = topicOf(t);
  if (topic === undefined || conn.customerData === true) return { value: topic, hidden: false };
  const people = arr(t['current_participants']).map((x) => party(x, conn));
  const ok = people.length > 0 && people.every((x) => x.visible);
  return ok ? { value: topic, hidden: false } : { value: CUSTOMER_TEXT_HIDDEN, hidden: true };
}

function firstEntity(t: Record<string, unknown>): { type?: string; id?: string; label?: string } {
  const e = obj(arr(t['entities'])[0]);
  const id = e['id'];
  return {
    ...(str(e['type']) === undefined ? {} : { type: str(e['type']) as string }),
    ...(typeof id === 'string' || typeof id === 'number' ? { id: String(id) } : {}),
    ...(str(e['label']) === undefined ? {} : { label: str(e['label']) as string }),
  };
}

const topicOf = (t: Record<string, unknown>): string | undefined => str(obj(t['topic'])['value']);

/**
 * The shops of a thread for the allowlist check: the ids of its SHOP participants. An id that is not a number is
 * reported as undefined, so it fails the check; a thread with no SHOP participant gives an empty list.
 */
export function threadShops(t: Record<string, unknown>): Array<number | undefined> {
  const out: Array<number | undefined> = [];
  for (const p of arr(t['current_participants']).map(obj)) {
    if (str(p['type'])?.toUpperCase() !== 'SHOP') continue;
    const raw = p['id'];
    out.push(
      typeof raw === 'number'
        ? raw
        : typeof raw === 'string' && /^[0-9]{1,15}$/.test(raw)
          ? Number(raw)
          : undefined,
    );
  }
  return out;
}

export const THREAD_ID_RE: RegExp = /^[A-Za-z0-9-]{1,64}$/;

const THREAD_COLUMNS = [
  'thread_id',
  'topic',
  'entity_type',
  'entity_id',
  'entity_label',
  'last_message',
  'last_sender_type',
  'reply_needed_since',
  'messages',
];

export const listThreads: ToolDefinition = defineTool({
  name: 'list_threads',
  title: 'List message threads',
  description:
    'List message threads: customer messages on orders and offers, and seller-operator conversations. One row per thread with topic, the order or offer it is about, last message date, who wrote last, since when a shop reply is awaited, and message count. Filter by order_id, offer_id, kind or date; needs_reply keeps threads awaiting a shop reply. Messages of one thread: get_thread. Paged: pass nextCursor back as cursor.',
  kind: 'read',
  group: 'messages',
  shopScope: 'hidden',
  roles: ['operator', 'seller'],
  cost: 1,
  inputSchema: z.object({
    connection: connectionArg,
    order_id: orderIdArg.describe('Only threads about this Mirakl order id, e.g. ORD-1001-A.'),
    offer_id: offerIdFilterArg.describe('Only threads about this offer id (a number), e.g. 3001.'),
    kind: z
      .enum(['orders', 'offers', 'operator'])
      .optional()
      .describe('Kind of conversation: orders, offers, or operator (seller-operator). Default: all.'),
    updated_from: dateTimeArg('Threads with a message on or after'),
    needs_reply: z
      .boolean()
      .optional()
      .describe('true: only threads where a shop reply is awaited. Applied to the page Mirakl returned.'),
    cursor: cursorArg,
    format: formatArg,
  }),
  outputSchema: listThreadsOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    refuseWhenShopScoped(conn, 'list_threads');
    if (args.order_id !== undefined && args.offer_id !== undefined)
      throw new MbError(ErrorCode.InputInvalid, 'Pass order_id or offer_id, not both.', {
        hint: 'Run one call for the order and another for the offer.',
      });
    const wanted =
      args.order_id !== undefined ? 'orders' : args.offer_id !== undefined ? 'offers' : args.kind;
    if (
      args.kind !== undefined &&
      ((args.order_id !== undefined && args.kind !== 'orders') ||
        (args.offer_id !== undefined && args.kind !== 'offers'))
    )
      throw new MbError(ErrorCode.InputInvalid, 'kind does not match order_id or offer_id.', {
        hint: 'Drop kind, or use kind "orders" with order_id and "offers" with offer_id.',
      });
    const entityId = args.order_id ?? (args.offer_id === undefined ? undefined : String(args.offer_id));
    const { cursor, format, ...question } = args;
    const binding = bindingHash({ tool: 'list_threads', connection: conn.name, ...question });
    const from = cursor === undefined ? undefined : decodeCursor(cursor, binding);
    const pageToken = typeof from?.page === 'string' ? from.page : undefined;
    // A cursor may point inside a page: an answer that could not show all of it goes on there.
    const skip = from?.skip ?? 0;
    const { data } = await callMirakl(ctx, conn, THREADS, {
      query: {
        entity_type: wanted === undefined ? undefined : ENTITY_TYPES[wanted],
        entity_id: entityId === undefined ? undefined : [entityId],
        updated_since: args.updated_from,
        page_token: pageToken,
      },
    });
    const body = obj(data);
    const page = arr(body['data']).map(obj).slice(skip);
    const kept =
      args.needs_reply === true
        ? page.filter((t) => hasText(obj(t['metadata'])['shop_reply_needed_since']))
        : page;
    let hiddenAny = false;
    const rows = kept.map((t) => {
      const meta = obj(t['metadata']);
      const e = firstEntity(t);
      const sender = party(meta['last_sender'], conn);
      const topic = topicFor(t, conn);
      hiddenAny ||= topic.hidden;
      return {
        thread_id: str(t['id']),
        topic: topic.value,
        entity_type: e.type,
        entity_id: e.id,
        entity_label: e.label,
        last_message: str(meta['last_message_date']) ?? str(t['date_updated']),
        last_sender_type: sender.type,
        reply_needed_since: str(meta['shop_reply_needed_since']),
        messages: num(meta['total_count']),
      };
    });
    const next = str(body['next_page_token']);
    const tokenOk = next !== undefined && next.length <= 512 && /^[\x21-\x7e]+$/.test(next);
    const nextCursor = tokenOk ? encodeCursor(next, 1, binding) : undefined;
    const notes: string[] = [];
    if (next !== undefined && !tokenOk)
      notes.push('Mirakl sent a next-page token this tool cannot use; paging stops here.');
    if (args.needs_reply === true)
      notes.push(
        `needs_reply was applied to this page of ${page.length} thread(s) Mirakl returned; ${nextCursor === undefined ? 'there are no more pages' : 'follow nextCursor for more'}.`,
      );
    if (hiddenAny) notes.push(CUSTOMER_TEXT_NOTE);
    if (rows.length === 0 && cursor === undefined && nextCursor === undefined)
      notes.push('No threads match. Widen updated_from or remove a filter.');
    return shapeResult(ctx, {
      summary: (shownOf) => {
        const n = shownOf(rows);
        return `${n} thread(s) on ${where(conn)}${nextCursor === undefined && n === rows.length ? '' : ', more on the next page'}.`;
      },
      notes,
      format,
      resume: {
        rows,
        at: (shown) => ({
          nextCursor: encodeCursor(
            pageToken,
            1,
            binding,
            skip + page.indexOf(kept[shown - 1] as (typeof page)[number]) + 1,
          ),
        }),
      },
      blocks: [{ source: 'threads', rows, columns: THREAD_COLUMNS }],
      structured: {
        connection: conn.name,
        items: rows,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      },
      meta: { rows: rows.length },
    });
  },
});

const hasText = (v: unknown): boolean => typeof v === 'string' && v !== '';

export const getThread: ToolDefinition = defineTool({
  name: 'get_thread',
  title: 'Get a message thread',
  description:
    'Read one message thread by thread id: all the messages in the thread, each with date, sender, recipients and text, plus topic, what it is about and participants. Attachments are listed by name and size, never downloaded. Customer names, topics and message text show only when the connection allows customer data; shop and operator messages always show. Thread ids come from list_threads. Not paged.',
  kind: 'read',
  group: 'messages',
  shopScope: 'check',
  roles: ['operator', 'seller'],
  cost: 1,
  inputSchema: z.object({
    connection: connectionArg,
    thread_id: z
      .string()
      .regex(THREAD_ID_RE, 'thread id: letters, digits and - only, up to 64 characters')
      .describe('Thread id as returned by list_threads.'),
  }),
  outputSchema: getThreadOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    let data: unknown;
    try {
      ({ data } = await callMirakl(ctx, conn, THREAD, { path: { thread: args.thread_id } }));
    } catch (error) {
      if (isMbError(error) && error.code === ErrorCode.NotFound) {
        // With a shop allowlist a missing thread is worded like a thread of another shop (P2-12).
        assertShopGranted(conn, undefined, 'message thread');
        throw new MbError(ErrorCode.NotFound, `No message thread ${args.thread_id} on ${where(conn)}.`, {
          hint: 'Use list_threads to find thread ids; a seller credential sees only its own shop threads.',
        });
      }
      throw error;
    }
    const t = obj(data);
    // Shop allowlist: a thread carries its shops as SHOP participants. Every one must be granted and there must be at
    // least one; otherwise the thread is "not found" and nothing of it is returned.
    const shops = threadShops(t);
    if (shops.length === 0) assertShopGranted(conn, undefined, 'message thread');
    for (const id of shops) assertShopGranted(conn, id, 'message thread');
    const e = firstEntity(t);
    const meta = obj(t['metadata']);
    let hiddenAny = false;
    const participants = arr(t['current_participants']).map((p) => {
      const x = party(p, conn);
      hiddenAny ||= !x.visible;
      return { type: x.type, id: x.id, name: x.name };
    });
    const attachments: Array<{
      message_id: string | undefined;
      name: string | undefined;
      size: number | undefined;
    }> = [];
    let hiddenAttachments = 0;
    const messages = arr(t['messages']).map((m) => {
      const r = obj(m);
      const from = party(r['from'], conn);
      const id = str(r['id']);
      const rawBody = str(r['body']);
      if (!from.visible) hiddenAny = true;
      for (const a of arr(r['attachments'])) {
        // File names are chosen by their sender: a customer's are hidden like the rest of what they wrote.
        if (!from.visible) {
          hiddenAttachments++;
          continue;
        }
        const att = obj(a);
        attachments.push({ message_id: id, name: str(att['name']), size: num(att['size']) });
      }
      return {
        message_id: id,
        date: str(r['date_created']),
        sender_type: from.type,
        sender: from.name,
        recipients: arr(r['to'])
          .map((p) => {
            const x = party(p, conn);
            hiddenAny ||= !x.visible;
            return partyText(x);
          })
          .filter((x): x is string => x !== undefined)
          .join('; '),
        attachments: arr(r['attachments']).length,
        body: rawBody === undefined || from.visible ? rawBody : CUSTOMER_TEXT_HIDDEN,
      };
    });
    const total = num(meta['total_count']);
    const notes: string[] = [];
    if (total !== undefined && total > messages.length)
      notes.push(`Mirakl returned ${messages.length} of ${total} messages.`);
    if (attachments.length > 0)
      notes.push('Attachments are listed by name and size; this tool never downloads them.');
    if (hiddenAttachments > 0) {
      hiddenAny = true;
      notes.push(`${hiddenAttachments} attachment name(s) are hidden: customer data is off.`);
    }
    const topic = topicFor(t, conn);
    if (topic.hidden) hiddenAny = true;
    if (hiddenAny) notes.push(CUSTOMER_TEXT_NOTE);
    const details = [
      { field: 'thread_id', value: str(t['id']) },
      { field: 'topic', value: topic.value },
      { field: 'entity_type', value: e.type },
      { field: 'entity_id', value: e.id },
      { field: 'entity_label', value: e.label },
      { field: 'created', value: str(t['date_created']) },
      { field: 'last_message', value: str(meta['last_message_date']) },
      { field: 'reply_needed_since', value: str(meta['shop_reply_needed_since']) },
    ].filter((r) => r.value !== undefined);
    return shapeResult(ctx, {
      summary: `Thread ${args.thread_id} on ${where(conn)}: ${messages.length} message(s), ${attachments.length + hiddenAttachments} attachment(s).`,
      notes,
      blocks: [
        { source: 'thread', rows: details, columns: ['field', 'value'] },
        { source: 'participants', rows: participants, columns: ['type', 'id', 'name'] },
        {
          source: 'messages',
          rows: messages,
          columns: ['message_id', 'date', 'sender_type', 'sender', 'recipients', 'attachments', 'body'],
          format: 'json',
        },
        { source: 'attachments', rows: attachments, columns: ['message_id', 'name', 'size'] },
      ],
      structured: {
        connection: conn.name,
        threadId: args.thread_id,
        fields: details,
        participants,
        messages,
        attachments,
      },
      meta: { rows: messages.length },
    });
  },
});
