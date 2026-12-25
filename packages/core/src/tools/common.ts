// SPDX-License-Identifier: Apache-2.0
// The shared argument vocabulary (docs/dev/tool-conventions.md, "Arguments"). One name per concept, defined once:
// tools import these instead of declaring their own, and a test refuses argument names outside this list.
import { z } from 'zod';
import { DEFAULT_LIMITS, HARD_LIMITS, type ToolContext } from '../context.ts';
import { ErrorCode, MbError } from '../errors.ts';
import { fullDateTime } from '../mirakl/client.ts';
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

/** One order line id (a Mirakl order line id such as ORD-1001-A-1), required; used inside `lines` of write tools. */
export const lineIdArg: z.ZodString = id('line id').describe('Mirakl order line id, e.g. ORD-1001-A-1.');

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

const ZONE_LESS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?$/;

/**
 * A date-time without a zone means UTC, on every host (never the machine's local time): it gets a `Z` before it is
 * parsed or sent upstream. Date-only values and values with an offset are unchanged.
 */
export function normaliseDateTime(value: string): string {
  return ZONE_LESS_RE.test(value) ? `${value}Z` : value;
}

/** Whether a value in the right format is a date that exists: no month 13, no 30 February, no 25:00. */
function isRealDateTime(value: string): boolean {
  if (!DATETIME_RE.test(value)) return true; // the format check reports it
  const day = value.slice(0, 10);
  const t = Date.parse(`${day}T00:00:00Z`);
  // Some engines roll 30 February over to March: the day must come back unchanged.
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== day) return false;
  return !Number.isNaN(Date.parse(fullDateTime(value)));
}
const NOT_A_DATE = 'not a valid date: no such day or time (ISO 8601, e.g. 2026-01-31T00:00:00Z)';

export const dateTimeArg = (what: string): z.ZodOptional<z.ZodString> =>
  z
    .string()
    .regex(DATETIME_RE, 'an ISO 8601 date or date-time, e.g. 2026-01-31T00:00:00Z')
    .refine(isRealDateTime, NOT_A_DATE)
    .overwrite(normaliseDateTime)
    .optional()
    .describe(`${what}, ISO 8601, e.g. 2026-01-31.`);

/** A required date: the same schema and wording as `dateTimeArg`. */
export const requiredDateTimeArg = (what: string): z.ZodString =>
  z
    .string()
    .regex(DATETIME_RE, 'an ISO 8601 date or date-time, e.g. 2026-01-31T00:00:00Z')
    .refine(isRealDateTime, NOT_A_DATE)
    .overwrite(normaliseDateTime)
    .describe(`${what}, ISO 8601, e.g. 2026-01-31.`);

/** A date alone means the whole day: its last second. A full date-time is kept as given. */
export const endOfDay = (v: string | undefined): string | undefined =>
  v !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T23:59:59Z` : v;

/**
 * Refuses a `<field>_from` / `<field>_to` range that ends before it starts, before any request. A `_to` without a time
 * counts as the whole day, so a range inside one day passes.
 */
export function refuseReversedRanges(
  args: Readonly<Record<string, unknown>>,
  fields: readonly ('created' | 'updated')[],
): void {
  for (const field of fields) {
    const from = args[`${field}_from`];
    const to = args[`${field}_to`];
    if (typeof from !== 'string' || typeof to !== 'string') continue;
    if (Date.parse(endOfDay(to) as string) < Date.parse(from))
      throw new MbError(
        ErrorCode.InputInvalid,
        `${field}_to is before ${field}_from: the date range ends before it starts.`,
        { hint: `Swap ${field}_from and ${field}_to, or leave one of them out.` },
      );
  }
}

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
  .describe('nextCursor from the previous page; same limit.');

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
  // Phase 7 (writes, ADR-0024).
  'approval_id',
  'body',
  'to',
  'line_id',
  'reason_code',
  'offers',
  'accept_all',
  'refuse_all',
  'lines',
  'carrier_code',
  'carrier_name',
  'carrier_url',
  'tracking_number',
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

// ---- Shop scope (ADR-0018) ------------------------------------------------------------------------------------------
// A connection may carry a shop allowlist (an operator grant limited to some shops). Without one, and for every seller
// connection, none of these helpers changes anything. With one, they fail closed: a shop that is missing from a record
// counts as outside the allowlist.

/** Most shop ids sent upstream in one filter: the same maximum as the `shop_ids` argument. */
export const MAX_FILTER_SHOPS = 100;

/** The shops this connection is limited to; undefined when it is not limited. */
export function shopAllowlist(conn: Connection): readonly number[] | undefined {
  return conn.role === 'operator' ? conn.shopAllowlist : undefined;
}

/**
 * The shop filter of an upstream list that takes at most one `shop_id`, for a composite part that would otherwise read
 * across shops: no allowlist reads everything (`{}`); with an allowlist, exactly one shop (the one asked for, or the
 * only one granted) is sent as the filter; several shops cannot be expressed, so the part is skipped (`undefined`)
 * rather than read unfiltered and reduced afterwards (owner decision 5, ADR-0018).
 */
export function singleShopQuery(
  conn: Connection,
  shopIds: readonly number[] | undefined,
): { shop_id?: number } | undefined {
  if (shopAllowlist(conn) === undefined)
    return shopIds?.length === 1 ? { shop_id: shopIds[0] as number } : {};
  return shopIds?.length === 1 ? { shop_id: shopIds[0] as number } : undefined;
}

/** PRI02 answers an operator only for one named shop: refused here, before a request that Mirakl would reject. */
export function requirePriceImportShop(conn: Connection, shopId: number | undefined, hint: string): void {
  if (conn.role === 'operator' && shopId === undefined)
    throw new MbError(
      ErrorCode.InputInvalid,
      'Price imports need a shop with an operator credential: Mirakl lists them for one shop at a time.',
      { hint },
    );
}

/** The coverage detail of a part skipped by `singleShopQuery`. Ours, no upstream text. */
export const SEVERAL_SHOPS_SKIP =
  'Not read for a grant limited to several shops: this list can only be filtered by one shop. Ask about one shop.';

const SHOP_NOT_GRANTED_HINT =
  'Use only shops this grant allows (whoami shows them), or leave the shop argument out to use all of them.';

function notGranted(id: number): MbError {
  return new MbError(ErrorCode.ShopNotGranted, `Shop ${id} is not among the shops this grant allows.`, {
    hint: SHOP_NOT_GRANTED_HINT,
  });
}

/**
 * The shop ids a list call filters by. No allowlist: the ids as given. With one: no ids given means the allowlist, an id
 * outside it is refused (MB_SHOP_NOT_GRANTED) before any request. An allowlist too long to send as one filter must be
 * narrowed by the caller.
 */
export function narrowShops(conn: Connection, ids: readonly number[] | undefined): number[] | undefined {
  const allowed = shopAllowlist(conn);
  if (allowed === undefined) return ids === undefined ? undefined : [...ids];
  if (ids === undefined) {
    if (allowed.length > MAX_FILTER_SHOPS)
      throw new MbError(
        ErrorCode.InputInvalid,
        `This grant covers ${allowed.length} shops, more than one call can filter by.`,
        { hint: `Name the shops to look at (up to ${MAX_FILTER_SHOPS} of the shops granted).` },
      );
    return [...allowed];
  }
  for (const id of ids) if (!allowed.includes(id)) throw notGranted(id);
  return [...ids];
}

/**
 * The one shop an upstream filter takes. With an allowlist: the shop given must be in it; none given is allowed only
 * when the allowlist is a single shop. The call is never run unfiltered.
 */
export function narrowSingleShop(conn: Connection, id: number | undefined): number | undefined {
  const allowed = shopAllowlist(conn);
  if (allowed === undefined) return id;
  if (id !== undefined) {
    if (!allowed.includes(id)) throw notGranted(id);
    return id;
  }
  const [only] = allowed;
  if (allowed.length === 1 && only !== undefined) return only;
  throw new MbError(
    ErrorCode.InputInvalid,
    'Give shop_id: this grant covers several shops and this call takes one.',
    {
      hint: 'Give shop_id (one of the shops granted); whoami shows them.',
    },
  );
}

/**
 * A single record's shop checked against the allowlist, for tools with no shop filter. A shop outside it, or no shop at
 * all, answers MB_NOT_FOUND worded so it does not say whether the record exists for another shop. Call it before
 * anything of the response is used.
 */
export function assertShopGranted(conn: Connection, shopId: number | undefined, what = 'record'): void {
  const allowed = shopAllowlist(conn);
  if (allowed === undefined) return;
  if (shopId === undefined || !allowed.includes(shopId))
    throw new MbError(ErrorCode.NotFound, `No ${what} found among the shops this grant allows.`, {
      hint: 'Check the id, and that the shop is one of the shops granted (whoami shows them).',
    });
}

/** Rows kept after the shop check: with an allowlist, those whose shop id is present and granted. */
export function keepGrantedRows<T>(
  conn: Connection,
  rows: readonly T[],
  shopOf: (row: T) => number | undefined,
): { readonly rows: T[]; readonly dropped: number } {
  const allowed = shopAllowlist(conn);
  if (allowed === undefined) return { rows: [...rows], dropped: 0 };
  const kept = rows.filter((r) => {
    const id = shopOf(r);
    return id !== undefined && allowed.includes(id);
  });
  return { rows: kept, dropped: rows.length - kept.length };
}

/** The note for rows the shop check dropped: our words and a count, nothing of the rows. */
export const grantedRowsNote = (dropped: number): string =>
  `${dropped} row(s) were left out because their shop is missing or not among the shops this grant allows.`;

/** Defence in depth for `hidden` tools: refuses a call when the connection has an allowlist, whatever was selected. */
export function refuseWhenShopScoped(conn: Connection, tool: string): void {
  if (shopAllowlist(conn) === undefined) return;
  throw new MbError(
    ErrorCode.ToolDisabled,
    `${tool} cannot be limited to the shops this grant allows, so it is not available on connection "${conn.name}".`,
    { hint: 'Use a tool that takes shop ids (search_orders, list_offers, list_product_imports ...).' },
  );
}

/** The note of a composite that re-reads upstream on every page: later pages may repeat or skip rows. */
export const PAGE_SHIFT_NOTE =
  'This report is read again for every page, so rows may shift between pages (a row can repeat or be missed). Re-run without a cursor for a consistent view.';
