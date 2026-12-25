// SPDX-License-Identifier: Apache-2.0
// The typed catalogue of Mirakl API calls this server may make (ADR-0007). Each operation is a constant: its code,
// method, path template, the roles that may call it and every query parameter it accepts with a type. The client
// builds URLs only from these definitions, with values encoded by URLSearchParams and path segments checked and
// encoded one by one. There is no way to send a path or a query string that is not defined here. Besides GET, only
// the write operations of ADR-0024 exist, each with a declared body kind; only the write runner sends them.
import { MAX_CACHE_TTL_MS } from '../query-cache.ts';
import type { Role } from './connection.ts';

/**
 * - `string`: one value; `csv`: a list sent comma-joined (`order_ids=a,b`); `multi`: a list sent as repeated
 *   parameters (`order_id=a&order_id=b`); `int`, `bool`; `datetime`: ISO 8601 date-time, sent as given;
 *   `instant`: the same input, always sent as a full RFC 3339 date-time (for APIs that refuse a date alone).
 */
export type ParamType = 'string' | 'csv' | 'multi' | 'int' | 'bool' | 'datetime' | 'instant';

export interface ParamSpec {
  readonly type: ParamType;
  /** The roles that may send it; default every role of the operation. */
  readonly roles?: readonly Role[];
}

/** How a write operation's body is sent: none, a JSON document, or `multipart/form-data` with one JSON part. */
export type BodyKind = 'none' | 'json' | 'multipart';

export interface Operation {
  /** Mirakl's API code (OR11, P11 …): our label in logs, errors and docs. */
  readonly code: string;
  /** GET for reads; PUT or POST only for the write operations of ADR-0024. */
  readonly method: 'GET' | 'PUT' | 'POST';
  /** Write operations only: how the body is sent. */
  readonly body?: BodyKind;
  /** Relative to the API base, starting with `/`; `{name}` marks a path parameter. */
  readonly path: string;
  readonly roles: readonly Role[];
  readonly params: Readonly<Record<string, ParamSpec>>;
  /** `json` (default) or `text` for downloadable reports (CSV, XML). */
  readonly response?: 'json' | 'text';
  /**
   * The answer may be cached per credential for this long (ADR-0025). Absent: never cached. Only for reads of
   * definitions that change rarely; never orders, offers, messages, customer data, imports or accounting.
   */
  readonly cache?: CachePolicy;
}

export interface CachePolicy {
  /** How long an answer is used, at most `MAX_CACHE_TTL_MS`. */
  readonly ttlMs: number;
  /** The array a whole answer holds. An answer without it (empty, or another shape) is passed on and not kept. */
  readonly list: string;
  /** It may also be kept in a store shared between processes (Workers). Only for answers without personal data. */
  readonly shared: boolean;
  /** What of the answer is kept and returned: drops fields no tool reads, such as contact or bank details. */
  readonly keep?: (data: unknown) => unknown;
}

export class OperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OperationError';
  }
}

const CODE_RE = /^[A-Z]{1,3}[0-9]{2}$/;
const PATH_RE = /^(?:\/(?:[a-z][a-z0-9_-]*|\{[a-z_]+\}))+$/;
const PARAM_RE = /^[a-z][a-z0-9_]*$/;

const registry = new Map<string, Operation>();

/** The only write operations that may exist (ADR-0024). Adding one needs an ADR. */
export const WRITE_CODES: ReadonlySet<string> = new Set([
  'OR21',
  'OR23',
  'OR24',
  'M12',
  'OR62',
  'OR63',
  'OF24',
]);

/** Whether an operation changes the marketplace. */
export const isWriteOperation = (op: Pick<Operation, 'method'>): boolean => op.method !== 'GET';

/** Defines an operation once, at module load; refuses malformed definitions and duplicates. */
export function defineOperation(op: Operation): Operation {
  if (!CODE_RE.test(op.code))
    throw new OperationError(`Operation code "${op.code}" is not a Mirakl API code.`);
  if (op.method !== 'GET' && op.method !== 'PUT' && op.method !== 'POST')
    throw new OperationError(`${op.code}: only GET, PUT and POST operations exist (ADR-0024).`);
  if (op.method === 'GET' && op.body !== undefined)
    throw new OperationError(`${op.code}: a GET operation has no body.`);
  if (op.method !== 'GET') {
    if (!WRITE_CODES.has(op.code))
      throw new OperationError(`${op.code}: not a write operation listed in ADR-0024.`);
    if (op.body === undefined)
      throw new OperationError(`${op.code}: a write operation declares its body kind.`);
    if (op.response === 'text') throw new OperationError(`${op.code}: a write operation answers JSON.`);
  }
  if (!PATH_RE.test(op.path))
    throw new OperationError(`${op.code}: path "${op.path}" is not a plain template.`);
  if (op.roles.length === 0) throw new OperationError(`${op.code}: at least one role is required.`);
  for (const name of Object.keys(op.params)) {
    if (!PARAM_RE.test(name)) throw new OperationError(`${op.code}: parameter "${name}" is not snake_case.`);
  }
  if (op.cache !== undefined) {
    if (op.method !== 'GET' || op.response === 'text')
      throw new OperationError(`${op.code}: only a JSON read may be cached.`);
    if (!(op.cache.ttlMs > 0 && op.cache.ttlMs <= MAX_CACHE_TTL_MS))
      throw new OperationError(`${op.code}: the cache lifetime must be above 0 and at most 10 minutes.`);
  }
  if (registry.has(op.code)) throw new OperationError(`Operation ${op.code} is defined twice.`);
  const frozen = Object.freeze({
    ...op,
    roles: Object.freeze([...op.roles]),
    params: Object.freeze({ ...op.params }),
    ...(op.cache === undefined ? {} : { cache: Object.freeze({ ...op.cache }) }),
  });
  registry.set(op.code, frozen);
  return frozen;
}

/** Every operation defined so far (the docs and tests read it). */
export function definedOperations(): Operation[] {
  return [...registry.values()];
}

const BOTH: readonly Role[] = ['operator', 'seller'];
const OPERATOR: readonly Role[] = ['operator'];
const SELLER: readonly Role[] = ['seller'];
/** The seller API's "act for this shop" parameter, accepted by most seller calls. */
const SHOP_ID: ParamSpec = { type: 'int', roles: SELLER };
const LOCALE: ParamSpec = { type: 'string' };

// Cache lifetimes (ADR-0025).
/** Platform codes (reasons, carriers, states …). */
const reference = (list: string): CachePolicy => ({ ttlMs: 10 * 60_000, shared: true, list });
/** The catalog model: an operator may be changing it while a seller's rejected file is being looked at. */
const catalog = (list: string): CachePolicy => ({ ttlMs: 5 * 60_000, shared: true, list });

/** The shop fields any tool reads (`shopRow`, `shopDetails`, name resolution, reports). */
const SHOP_FIELDS = [
  'shop_id',
  'shop_name',
  'shop_state',
  'suspension_type',
  'closed_from',
  'closed_to',
  'premium',
  'date_created',
  'last_updated_date',
  'approval_rate',
  'approval_delay',
  'order_messages_response_delay',
  'grade',
  'evaluations_count',
  'offers_count',
  'orders_count',
  'channels',
] as const;

const record = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const pick = (v: unknown, names: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(names.filter((n) => n in record(v)).map((n) => [n, record(v)[n]]));

/** S20 also answers bank, billing and contact details: none of it is kept. */
function keepShopFields(data: unknown): unknown {
  const body = record(data);
  const shops = Array.isArray(body['shops']) ? body['shops'] : [];
  return {
    ...pick(body, ['total_count']),
    shops: shops.map((s) => ({
      ...pick(s, SHOP_FIELDS),
      ...('kyc' in record(s) ? { kyc: pick(record(s)['kyc'], ['status']) } : {}),
    })),
  };
}

// ---- Platform ------------------------------------------------------------------------------------------------------

/** V01: health check; the body is informational and may change. */
export const VERSION: Operation = defineOperation({
  code: 'V01',
  method: 'GET',
  path: '/version',
  roles: BOTH,
  params: {},
});

/** A01: the seller's own shop. */
export const ACCOUNT: Operation = defineOperation({
  code: 'A01',
  method: 'GET',
  path: '/account',
  roles: SELLER,
  params: { shop_id: SHOP_ID },
});

export const LOCALES: Operation = defineOperation({
  code: 'L01',
  method: 'GET',
  path: '/locales',
  roles: BOTH,
  params: {},
  cache: reference('locales'),
});
export const SHIPPING_TYPES: Operation = defineOperation({
  code: 'SH12',
  method: 'GET',
  path: '/shipping/types',
  roles: BOTH,
  params: { locale: LOCALE, shop_id: SHOP_ID },
  cache: reference('shipping_types'),
});
export const CARRIERS: Operation = defineOperation({
  code: 'SH21',
  method: 'GET',
  path: '/shipping/carriers',
  roles: BOTH,
  params: { shop_id: SHOP_ID },
  cache: reference('carriers'),
});
export const REASONS: Operation = defineOperation({
  code: 'RE01',
  method: 'GET',
  path: '/reasons',
  roles: BOTH,
  params: { locale: LOCALE, shop_id: SHOP_ID },
  cache: reference('reasons'),
});
export const OFFER_STATES: Operation = defineOperation({
  code: 'OF61',
  method: 'GET',
  path: '/offers/states',
  roles: BOTH,
  params: { locale: LOCALE, shop_id: SHOP_ID },
  cache: reference('offer_states'),
});
export const CHANNELS: Operation = defineOperation({
  code: 'CH11',
  method: 'GET',
  path: '/channels',
  roles: BOTH,
  params: { locale: LOCALE, shop_id: SHOP_ID },
  cache: reference('channels'),
});
export const ADDITIONAL_FIELDS: Operation = defineOperation({
  code: 'AF01',
  method: 'GET',
  path: '/additional_fields',
  roles: BOTH,
  params: { entities: { type: 'csv' }, locale: LOCALE, shop_id: SHOP_ID },
  cache: reference('additional_fields'),
});

// ---- Shops ---------------------------------------------------------------------------------------------------------

/** S20: shops, offset-paginated. */
export const SHOPS: Operation = defineOperation({
  code: 'S20',
  method: 'GET',
  path: '/shops',
  roles: OPERATOR,
  params: {
    shop_ids: { type: 'csv' },
    updated_since: { type: 'datetime' },
    paginate: { type: 'bool' },
    max: { type: 'int' },
    offset: { type: 'int' },
  },
  // Memory only: shop data is about businesses and people.
  cache: { ttlMs: 2 * 60_000, shared: false, list: 'shops', keep: keepShopFields },
});

// ---- Orders --------------------------------------------------------------------------------------------------------

/** OR11: orders, offset-paginated (`max` up to 100). The operator API filters across shops and commercial orders. */
export const ORDERS: Operation = defineOperation({
  code: 'OR11',
  method: 'GET',
  path: '/orders',
  roles: BOTH,
  params: {
    order_ids: { type: 'csv' },
    commercial_ids: { type: 'csv', roles: OPERATOR },
    shop_ids: { type: 'csv', roles: OPERATOR },
    product_skus: { type: 'csv', roles: OPERATOR },
    order_state_codes: { type: 'csv' },
    start_date: { type: 'datetime' },
    end_date: { type: 'datetime' },
    start_update_date: { type: 'datetime' },
    end_update_date: { type: 'datetime' },
    has_incident: { type: 'bool' },
    customer_debited: { type: 'bool' },
    paginate: { type: 'bool' },
    max: { type: 'int' },
    offset: { type: 'int' },
    locale: LOCALE,
    shop_id: SHOP_ID,
  },
});

/** ST11: shipments, seek-paginated (`limit`, `page_token`). */
export const SHIPMENTS: Operation = defineOperation({
  code: 'ST11',
  method: 'GET',
  path: '/shipments',
  roles: BOTH,
  params: {
    order_id: { type: 'multi' },
    shipment_state_code: { type: 'multi' },
    last_updated_from: { type: 'datetime' },
    last_updated_to: { type: 'datetime' },
    limit: { type: 'int' },
    page_token: { type: 'string' },
    shop_id: SHOP_ID,
  },
});

// ---- Offers --------------------------------------------------------------------------------------------------------

/** P11: offers for up to 100 products (by product SKU). */
export const PRODUCT_OFFERS: Operation = defineOperation({
  code: 'P11',
  method: 'GET',
  path: '/products/offers',
  roles: BOTH,
  params: {
    product_ids: { type: 'csv' },
    offer_state_codes: { type: 'csv' },
    all_offers: { type: 'bool' },
    channel_codes: { type: 'csv' },
    all_channels: { type: 'bool' },
    pricing_channel_code: { type: 'string' },
    shop_ids: { type: 'csv', roles: OPERATOR },
    locale: LOCALE,
    shop_id: SHOP_ID,
  },
});

/** OF22: one offer. */
export const OFFER: Operation = defineOperation({
  code: 'OF22',
  method: 'GET',
  path: '/offers/{offer}',
  roles: BOTH,
  params: { pricing_channel_code: { type: 'string' }, locale: LOCALE, shop_id: SHOP_ID },
});

// ---- Catalog model -------------------------------------------------------------------------------------------------

export const HIERARCHIES: Operation = defineOperation({
  code: 'H11',
  method: 'GET',
  path: '/hierarchies',
  roles: BOTH,
  params: { hierarchy: { type: 'string' }, max_level: { type: 'int' }, locale: LOCALE, shop_id: SHOP_ID },
  cache: catalog('hierarchies'),
});

export const ATTRIBUTES: Operation = defineOperation({
  code: 'PM11',
  method: 'GET',
  path: '/products/attributes',
  roles: BOTH,
  params: { hierarchy: { type: 'string' }, max_level: { type: 'int' }, locale: LOCALE, shop_id: SHOP_ID },
  cache: catalog('attributes'),
});

export const VALUE_LISTS: Operation = defineOperation({
  code: 'VL11',
  method: 'GET',
  path: '/values_lists',
  roles: BOTH,
  params: { code: { type: 'string' }, locale: LOCALE, shop_id: SHOP_ID },
  cache: catalog('values_lists'),
});

// ---- Imports -------------------------------------------------------------------------------------------------------

/** P51: product import trackings, filtered by status, shop and date. Not paginated (`total_count`). */
export const PRODUCT_IMPORTS: Operation = defineOperation({
  code: 'P51',
  method: 'GET',
  path: '/products/imports',
  roles: BOTH,
  params: {
    last_request_date: { type: 'datetime' },
    status: { type: 'string' },
    shop_id: { type: 'int' },
  },
});

export const PRODUCT_IMPORT: Operation = defineOperation({
  code: 'P42',
  method: 'GET',
  path: '/products/imports/{import}',
  roles: BOTH,
  params: { shop_id: SHOP_ID },
});

export const PRODUCT_IMPORT_ERRORS: Operation = defineOperation({
  code: 'P44',
  method: 'GET',
  path: '/products/imports/{import}/error_report',
  roles: BOTH,
  params: { shop_id: SHOP_ID },
  response: 'text',
});

/** P47: the source-file (transformation) error report, when the file itself could not be read. */
export const PRODUCT_IMPORT_TRANSFORMATION_ERRORS: Operation = defineOperation({
  code: 'P47',
  method: 'GET',
  path: '/products/imports/{import}/transformation_error_report',
  roles: BOTH,
  params: { shop_id: SHOP_ID },
  response: 'text',
});

export const OFFER_IMPORT: Operation = defineOperation({
  code: 'OF02',
  method: 'GET',
  path: '/offers/imports/{import}',
  roles: BOTH,
  params: { shop_id: SHOP_ID },
});

export const OFFER_IMPORT_ERRORS: Operation = defineOperation({
  code: 'OF03',
  method: 'GET',
  path: '/offers/imports/{import}/error_report',
  roles: BOTH,
  params: { shop_id: SHOP_ID },
  response: 'text',
});

export const HIERARCHY_IMPORT: Operation = defineOperation({
  code: 'H02',
  method: 'GET',
  path: '/hierarchies/imports/{import}',
  roles: OPERATOR,
  params: {},
});

export const HIERARCHY_IMPORT_ERRORS: Operation = defineOperation({
  code: 'H03',
  method: 'GET',
  path: '/hierarchies/imports/{import}/error_report',
  roles: OPERATOR,
  params: {},
  response: 'text',
});

export const ATTRIBUTE_IMPORT: Operation = defineOperation({
  code: 'PM02',
  method: 'GET',
  path: '/products/attributes/imports/{import}',
  roles: OPERATOR,
  params: {},
});

export const ATTRIBUTE_IMPORT_ERRORS: Operation = defineOperation({
  code: 'PM03',
  method: 'GET',
  path: '/products/attributes/imports/{import}/error_report',
  roles: OPERATOR,
  params: {},
  response: 'text',
});

export const VALUE_LIST_IMPORT: Operation = defineOperation({
  code: 'VL02',
  method: 'GET',
  path: '/values_lists/imports/{import}',
  roles: OPERATOR,
  params: {},
});

export const VALUE_LIST_IMPORT_ERRORS: Operation = defineOperation({
  code: 'VL03',
  method: 'GET',
  path: '/values_lists/imports/{import}/error_report',
  roles: OPERATOR,
  params: {},
  response: 'text',
});

// ---- Phase 6: messages, order documents, returns, offer imports and exports, shop documents, accounting ----------
// Sources and to-verify status: docs/RESEARCH.md, "Phase 6 APIs". Operator access to the seller-documented import
// statuses (OF04, PRI02, STO02) is to-verify: tools degrade to a note when the operator API answers 403 or 404.

/** M11: message threads on orders, offers and seller-operator conversations; seek-paginated (`page_token`). */
export const THREADS: Operation = defineOperation({
  code: 'M11',
  method: 'GET',
  path: '/inbox/threads',
  roles: BOTH,
  params: {
    entity_type: { type: 'string' },
    entity_id: { type: 'csv' },
    updated_since: { type: 'instant' },
    with_messages: { type: 'bool' },
    channel_codes: { type: 'csv' },
    page_token: { type: 'string' },
    shop_id: SHOP_ID,
  },
});

/** M10: one thread with its messages and attachment names (attachments are never downloaded). */
export const THREAD: Operation = defineOperation({
  code: 'M10',
  method: 'GET',
  path: '/inbox/threads/{thread}',
  roles: BOTH,
  params: { shop_id: SHOP_ID },
});

/** OR72: documents attached to orders (invoices, labels, delivery notes): metadata only, never the files (OR73). */
export const ORDER_DOCUMENTS: Operation = defineOperation({
  code: 'OR72',
  method: 'GET',
  path: '/orders/documents',
  roles: BOTH,
  params: { order_ids: { type: 'csv' }, shop_id: SHOP_ID },
});

/** RT11: returns, seek-paginated; list filters are repeated parameters. Instances without returns answer 403/404. */
export const RETURNS: Operation = defineOperation({
  code: 'RT11',
  method: 'GET',
  path: '/returns',
  roles: BOTH,
  params: {
    return_id: { type: 'multi' },
    return_state: { type: 'multi' },
    return_creation_date_from: { type: 'datetime' },
    return_creation_date_to: { type: 'datetime' },
    return_last_updated_from: { type: 'datetime' },
    return_last_updated_to: { type: 'datetime' },
    order_commercial_id: { type: 'multi' },
    order_line_id: { type: 'multi' },
    page_token: { type: 'string' },
    shop_id: SHOP_ID,
  },
});

/** DO01: document types (codes and labels) for order and shop documents. */
export const DOCUMENT_TYPES: Operation = defineOperation({
  code: 'DO01',
  method: 'GET',
  path: '/documents',
  roles: BOTH,
  params: { entities: { type: 'csv' }, locale: LOCALE },
});

/** OF04: offer import trackings, seek-paginated. Documented for sellers; operator access to-verify. */
export const OFFER_IMPORTS: Operation = defineOperation({
  code: 'OF04',
  method: 'GET',
  path: '/offers/imports',
  roles: BOTH,
  params: {
    start_date: { type: 'datetime' },
    end_date: { type: 'datetime' },
    status: { type: 'string' },
    mode: { type: 'string' },
    origins: { type: 'multi' },
    page_token: { type: 'string' },
    shop_id: { type: 'int' },
  },
});

/** PRI02: price import trackings, seek-paginated. Import ids are strings here. */
export const PRICE_IMPORTS: Operation = defineOperation({
  code: 'PRI02',
  method: 'GET',
  path: '/offers/pricing/imports',
  roles: BOTH,
  params: {
    import_id: { type: 'multi' },
    start_date: { type: 'datetime' },
    end_date: { type: 'datetime' },
    status: { type: 'string' },
    origins: { type: 'multi' },
    page_token: { type: 'string' },
    shop_id: { type: 'int' },
  },
});

export const PRICE_IMPORT_ERRORS: Operation = defineOperation({
  code: 'PRI03',
  method: 'GET',
  path: '/offers/pricing/imports/{import}/error_report',
  roles: BOTH,
  params: { shop_id: SHOP_ID },
  response: 'text',
});

/** STO02: one stock import's status. There is no documented list of stock imports. */
export const STOCK_IMPORT: Operation = defineOperation({
  code: 'STO02',
  method: 'GET',
  path: '/offers/stock/imports/{import}/status',
  roles: BOTH,
  params: { shop_id: SHOP_ID },
});

export const STOCK_IMPORT_ERRORS: Operation = defineOperation({
  code: 'STO03',
  method: 'GET',
  path: '/offers/stock/imports/{import}/error_report',
  roles: BOTH,
  params: { shop_id: SHOP_ID },
  response: 'text',
});

/** OF21: the seller's own offers, offset-paginated (`max` up to 100). */
export const SHOP_OFFERS: Operation = defineOperation({
  code: 'OF21',
  method: 'GET',
  path: '/offers',
  roles: SELLER,
  params: {
    offer_state_codes: { type: 'csv' },
    sku: { type: 'string' },
    product_id: { type: 'string' },
    max: { type: 'int' },
    offset: { type: 'int' },
    locale: LOCALE,
    shop_id: SHOP_ID,
  },
});

/**
 * OF51: offers as a CSV file. With `last_request_date` it returns offers changed since then (deleted and inactive
 * ones included); without it every active offer of the marketplace, which can be large: tools always send a date.
 * The asynchronous export (OF52) starts with a POST and stays out of reach in v1 (ADR-0010).
 */
export const OFFERS_EXPORT: Operation = defineOperation({
  code: 'OF51',
  method: 'GET',
  path: '/offers/export',
  roles: BOTH,
  params: {
    last_request_date: { type: 'datetime' },
    channel_codes: { type: 'csv' },
    include_inactive_offers: { type: 'bool' },
    shop_id: SHOP_ID,
  },
  response: 'text',
});

/** S30: documents shops uploaded (identity, company registration …): metadata only, never the files (S31). */
export const SHOP_DOCUMENTS: Operation = defineOperation({
  code: 'S30',
  method: 'GET',
  path: '/shops/documents',
  roles: BOTH,
  params: {
    shop_ids: { type: 'csv', roles: OPERATOR },
    include_deleted: { type: 'bool', roles: OPERATOR },
    updated_since: { type: 'datetime', roles: OPERATOR },
    shop_id: SHOP_ID,
  },
});

/**
 * IV01: accounting documents (invoices and credit notes), offset-paginated. Read only: the download (IV02) and every
 * payment operation stay out of scope. The operator filters one shop with `shop` (not `shop_ids`).
 */
export const ACCOUNTING_DOCUMENTS: Operation = defineOperation({
  code: 'IV01',
  method: 'GET',
  path: '/invoices',
  roles: BOTH,
  params: {
    start_date: { type: 'datetime' },
    end_date: { type: 'datetime' },
    type: { type: 'string' },
    states: { type: 'csv' },
    payment_status: { type: 'string' },
    currency: { type: 'string' },
    shop: { type: 'int', roles: OPERATOR },
    max: { type: 'int' },
    offset: { type: 'int' },
    shop_id: SHOP_ID,
  },
});

// ---- Writes (ADR-0024) ---------------------------------------------------------------------------------------------
// Sent only by the write runner (packages/core/src/writes/runner.ts), after a person approved the exact request, once
// and never retried. The operator side of the order calls is documented on the public portal but unverified (P7-09).

/** OR21: accept or refuse every line of an order waiting for acceptance; body `{order_lines: [{id, accepted}]}`. */
export const ACCEPT_ORDER_LINES: Operation = defineOperation({
  code: 'OR21',
  method: 'PUT',
  path: '/orders/{order_id}/accept',
  roles: BOTH,
  body: 'json',
  params: { shop_id: SHOP_ID },
});

/** OR23: set the carrier and tracking of an order; body `{carrier_code?, carrier_name?, carrier_url?, tracking_number?}`. */
export const UPDATE_TRACKING: Operation = defineOperation({
  code: 'OR23',
  method: 'PUT',
  path: '/orders/{order_id}/tracking',
  roles: BOTH,
  body: 'json',
  params: { shop_id: SHOP_ID },
});

/** OR24: confirm the shipment of an order in SHIPPING; no body. */
export const CONFIRM_SHIPMENT: Operation = defineOperation({
  code: 'OR24',
  method: 'PUT',
  path: '/orders/{order_id}/ship',
  roles: BOTH,
  body: 'none',
  params: { shop_id: SHOP_ID },
});

/** M12: reply to a message thread; `multipart/form-data` with a JSON `message_input` part `{body, to: [{type}]}`. */
export const REPLY_TO_THREAD: Operation = defineOperation({
  code: 'M12',
  method: 'POST',
  path: '/inbox/threads/{thread_id}/message',
  roles: BOTH,
  body: 'multipart',
  params: { shop_id: SHOP_ID },
});

/** OR62: open an incident on an order line; body `{reason_code}` (an INCIDENT_OPEN reason, RE01). */
export const OPEN_INCIDENT: Operation = defineOperation({
  code: 'OR62',
  method: 'PUT',
  path: '/orders/{order_id}/lines/{line_id}/open_incident',
  roles: BOTH,
  body: 'json',
  params: { shop_id: SHOP_ID },
});

/** OR63: close an incident on an order line; body `{reason_code}` (an INCIDENT_CLOSE reason, RE01). */
export const CLOSE_INCIDENT: Operation = defineOperation({
  code: 'OR63',
  method: 'PUT',
  path: '/orders/{order_id}/lines/{line_id}/close_incident',
  roles: BOTH,
  body: 'json',
  params: { shop_id: SHOP_ID },
});

/**
 * OF24: create, update or delete offers; body `{offers: [...]}`. Every field of an offer is replaced: fields not sent
 * are reset by Mirakl. Asynchronous: answers an import id (tracked with OF02). Seller only; `delete` is never sent.
 */
export const UPDATE_OFFERS: Operation = defineOperation({
  code: 'OF24',
  method: 'POST',
  path: '/offers',
  roles: SELLER,
  body: 'json',
  params: { shop_id: SHOP_ID },
});
