// SPDX-License-Identifier: Apache-2.0
// The shared argument vocabulary (docs/dev/tool-conventions.md, "Arguments"). One name per concept, defined once:
// tools import these instead of declaring their own, and a test refuses argument names outside this list.
import { z } from 'zod';
import { DEFAULT_LIMITS, HARD_LIMITS, type ToolContext } from '../context.ts';
import { ErrorCode, MbError } from '../errors.ts';
import type { Connection, Role } from '../mirakl/connection.ts';
import { ORDER_STATES } from '../mirakl/normalize.ts';

/** Mirakl identifiers: order ids, commercial ids, SKUs, codes. No commas (lists are comma-joined), no spaces. */
const ID_RE = /^[A-Za-z0-9_.:/-]{1,100}$/;
const CODE_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

const id = (what: string) =>
  z.string().regex(ID_RE, `${what}: letters, digits, - _ . : / only, no commas or spaces`);

export const connectionArg: z.ZodOptional<z.ZodString> = z
  .string()
  .regex(
    /^[a-z][a-z0-9_-]{0,31}$/,
    'a connection name: lower-case letters, digits, - and _, up to 32 characters',
  )
  .optional()
  .describe('Connection name, e.g. "prod". Default: the default connection; whoami lists them.');

export const orderIdArg: z.ZodOptional<z.ZodString> = id('order id')
  .optional()
  .describe('Mirakl order id, one per seller, e.g. ORD-1001-A.');

export const commercialIdArg: z.ZodOptional<z.ZodString> = id('commercial id')
  .optional()
  .describe(
    "Commercial order id: the customer's whole order, split into one Mirakl order per seller, e.g. ORD-1001.",
  );

export const orderIdsArg: z.ZodOptional<z.ZodArray<z.ZodString>> = z
  .array(id('order id'))
  .min(1)
  .max(100)
  .optional()
  .describe('Mirakl order ids (up to 100), e.g. ["ORD-1001-A"].');

export const commercialIdsArg: z.ZodOptional<z.ZodArray<z.ZodString>> = z
  .array(id('commercial id'))
  .min(1)
  .max(100)
  .optional()
  .describe('Commercial order ids (up to 100), e.g. ["ORD-1001"]. Operator only.');

export const shopIdsArg: z.ZodOptional<z.ZodArray<z.ZodNumber>> = z
  .array(z.number().int().min(1))
  .min(1)
  .max(100)
  .optional()
  .describe('Shop (seller) ids, e.g. [2001]. Operator only.');

export const shopIdArg: z.ZodOptional<z.ZodNumber> = z
  .number()
  .int()
  .min(1)
  .optional()
  .describe('One shop (seller) id, e.g. 2001.');

/** A shop (seller) name instead of an id; the tool resolves it against the shop list (operator credentials only). */
export const shopNameArg: z.ZodOptional<z.ZodString> = z
  .string()
  .trim()
  .min(2)
  .max(100)
  .optional()
  .describe(
    'Shop name instead of an id, e.g. "Pine & Pebble" (case and accents ignored). Not with the id. Operator only.',
  );

export const productSkusArg: z.ZodOptional<z.ZodArray<z.ZodString>> = z
  .array(id('product SKU'))
  .min(1)
  .max(100)
  .optional()
  .describe(
    'Product SKUs of the marketplace catalog (not seller offer SKUs), up to 100, e.g. ["PRD-TENT-2P"].',
  );

export const orderStatesArg: z.ZodOptional<
  z.ZodArray<z.ZodEnum<{ [K in (typeof ORDER_STATES)[number]]: K }>>
> = z
  .array(z.enum(ORDER_STATES))
  .min(1)
  .max(11)
  .optional()
  .describe('Order states, e.g. ["WAITING_ACCEPTANCE", "SHIPPING"].');

export const dateTimeArg = (what: string): z.ZodOptional<z.ZodString> =>
  z
    .string()
    .regex(DATETIME_RE, 'an ISO 8601 date or date-time, e.g. 2026-01-31T00:00:00Z')
    .optional()
    .describe(`${what}, ISO 8601, e.g. 2026-01-31.`);

/** A required date: the same schema and wording as `dateTimeArg`. */
export const requiredDateTimeArg = (what: string): z.ZodString =>
  z
    .string()
    .regex(DATETIME_RE, 'an ISO 8601 date or date-time, e.g. 2026-01-31T00:00:00Z')
    .describe(`${what}, ISO 8601, e.g. 2026-01-31.`);

export const codeArg = (what: string): z.ZodOptional<z.ZodString> =>
  z.string().regex(CODE_RE, `${what}: letters, digits, - _ . : only`).optional().describe(what);

export const offerIdArg: z.ZodNumber = z
  .number()
  .int()
  .min(1)
  .describe('Mirakl offer id (a number), e.g. 3001.');

/** An optional offer id filter (a number); `offerIdArg` is the required form. */
export const offerIdFilterArg: z.ZodOptional<z.ZodNumber> = offerIdArg
  .optional()
  .describe('Only this offer id (a number), e.g. 3001.');

/** Price and stock imports use string ids (e.g. "pri-7002"); product and offer imports use numbers. */
export const IMPORT_ID_RE: RegExp = /^[A-Za-z0-9-]{1,64}$/;

export const importIdArg: z.ZodUnion<readonly [z.ZodNumber, z.ZodString]> = z
  .union([z.number().int().min(1), z.string().regex(IMPORT_ID_RE, 'import id: letters, digits and - only')])
  .describe(
    'Import id returned when the file was sent: a number for product and offer imports, a text id such as pri-7002 for prices and stocks.',
  );

export const containsArg: z.ZodOptional<z.ZodString> = z
  .string()
  .min(1)
  .max(100)
  .optional()
  .describe('Keep rows whose code or label contains this text (case-insensitive), e.g. "color".');

export const limitArg = (
  max: number = HARD_LIMITS.maxRows,
  def: number = DEFAULT_LIMITS.defaultRows,
): z.ZodDefault<z.ZodNumber> =>
  z.number().int().min(1).max(max).default(def).describe(`Rows per page (1-${max}), e.g. 50.`);

export const cursorArg: z.ZodOptional<z.ZodString> = z
  .string()
  .max(1024)
  .optional()
  .describe('nextCursor from the previous page.');

export const formatArg: z.ZodDefault<z.ZodEnum<{ auto: 'auto'; table: 'table'; csv: 'csv'; json: 'json' }>> =
  z.enum(['auto', 'table', 'csv', 'json']).default('auto').describe('Data block format, e.g. csv.');

/** Every argument name a tool may use (the vocabulary lint). */
export const ARGUMENT_VOCABULARY: readonly string[] = Object.freeze([
  'connection',
  'order_id',
  'commercial_id',
  'order_ids',
  'commercial_ids',
  'shop_id',
  'shop_ids',
  'product_skus',
  'states',
  'created_from',
  'created_to',
  'updated_from',
  'updated_to',
  'has_incident',
  'include_shipments',
  'offer_id',
  'channel',
  'all_offers',
  'hierarchy',
  'max_level',
  'code',
  'kind',
  'import_id',
  'include_error_report',
  'status',
  'contains',
  'limit',
  'cursor',
  'format',
  'probe',
  // Phase 6: one name per concept across the new tools.
  'thread_id',
  'needs_reply',
  'include_documents',
  'include_returns',
  'shop_name',
]);

/** The connection a call runs in, refusing one whose role the tool does not support. */
export function resolveConnection(
  ctx: ToolContext,
  input: { connection?: string | undefined },
  roles: readonly Role[],
): Connection {
  const conn = ctx.connections.get(input.connection);
  if (!roles.includes(conn.role)) {
    throw new MbError(
      ErrorCode.RoleUnsupported,
      `This tool needs a ${roles.join(' or ')} credential; connection "${conn.name}" is ${conn.role}.`,
      {
        hint: `Pick a connection with the ${roles.join(' or ')} role (whoami lists them).`,
      },
    );
  }
  return conn;
}

/** A refusal for an argument a seller credential cannot use (it only sees its own shop). */
export function operatorOnly(
  conn: Connection,
  args: Record<string, unknown>,
  names: readonly string[],
): void {
  if (conn.role !== 'seller') return;
  const used = names.filter((n) => args[n] !== undefined);
  if (used.length > 0) {
    throw new MbError(
      ErrorCode.RoleUnsupported,
      `${used.join(', ')} only work with an operator credential.`,
      {
        hint: 'A seller credential only sees its own shop and its own orders: leave these arguments out.',
      },
    );
  }
}

/**
 * Whether a composite may read through `tool` for this caller: only tools the caller holds (fails closed when the
 * granted list is empty).
 */
export function mayRead(ctx: ToolContext, tool: string): boolean {
  return ctx.grantedTools.includes(tool);
}

/** "connection X (operator, https://…)" for summaries: our configuration, never upstream text. */
export function where(conn: Connection): string {
  return `connection "${conn.name}" (${conn.role})`;
}

/** The one note for an optional API this instance or credential cannot use: said once, the same way everywhere. */
export const notEnabledNote = (what: string): string =>
  `${what} could not be read: the API is not enabled on this instance, or this credential is not allowed to use it.`;
