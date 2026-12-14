// SPDX-License-Identifier: Apache-2.0
// The typed catalogue of Mirakl API calls this server may make (ADR-0007). Each operation is a constant: its code,
// method, path template, the roles that may call it and every query parameter it accepts with a type. The client
// builds URLs only from these definitions, with values encoded by URLSearchParams and path segments checked and
// encoded one by one. There is no way to send a path or a query string that is not defined here, and v1 defines
// only GET operations (ADR-0010).
import type { Role } from './connection.ts';

/**
 * - `string`: one value; `csv`: a list sent comma-joined (`order_ids=a,b`); `multi`: a list sent as repeated
 *   parameters (`order_id=a&order_id=b`); `int`, `bool`; `datetime`: ISO 8601 date-time.
 */
export type ParamType = 'string' | 'csv' | 'multi' | 'int' | 'bool' | 'datetime';

export interface ParamSpec {
  readonly type: ParamType;
  /** The roles that may send it; default every role of the operation. */
  readonly roles?: readonly Role[];
}

export interface Operation {
  /** Mirakl's API code (OR11, P11 …): our label in logs, errors and docs. */
  readonly code: string;
  readonly method: 'GET';
  /** Relative to the API base, starting with `/`; `{name}` marks a path parameter. */
  readonly path: string;
  readonly roles: readonly Role[];
  readonly params: Readonly<Record<string, ParamSpec>>;
  /** `json` (default) or `text` for downloadable reports (CSV, XML). */
  readonly response?: 'json' | 'text';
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

/** Defines an operation once, at module load; refuses malformed definitions and duplicates. */
export function defineOperation(op: Operation): Operation {
  if (!CODE_RE.test(op.code))
    throw new OperationError(`Operation code "${op.code}" is not a Mirakl API code.`);
  if (op.method !== 'GET')
    throw new OperationError(`${op.code}: only GET operations exist in v1 (ADR-0010).`);
  if (!PATH_RE.test(op.path))
    throw new OperationError(`${op.code}: path "${op.path}" is not a plain template.`);
  if (op.roles.length === 0) throw new OperationError(`${op.code}: at least one role is required.`);
  for (const name of Object.keys(op.params)) {
    if (!PARAM_RE.test(name)) throw new OperationError(`${op.code}: parameter "${name}" is not snake_case.`);
  }
  if (registry.has(op.code)) throw new OperationError(`Operation ${op.code} is defined twice.`);
  const frozen = Object.freeze({
    ...op,
    roles: Object.freeze([...op.roles]),
    params: Object.freeze({ ...op.params }),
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
});
export const SHIPPING_TYPES: Operation = defineOperation({
  code: 'SH12',
  method: 'GET',
  path: '/shipping/types',
  roles: BOTH,
  params: { locale: LOCALE, shop_id: SHOP_ID },
});
export const CARRIERS: Operation = defineOperation({
  code: 'SH21',
  method: 'GET',
  path: '/shipping/carriers',
  roles: BOTH,
  params: { shop_id: SHOP_ID },
});
export const REASONS: Operation = defineOperation({
  code: 'RE01',
  method: 'GET',
  path: '/reasons',
  roles: BOTH,
  params: { locale: LOCALE, shop_id: SHOP_ID },
});
export const OFFER_STATES: Operation = defineOperation({
  code: 'OF61',
  method: 'GET',
  path: '/offers/states',
  roles: BOTH,
  params: { locale: LOCALE, shop_id: SHOP_ID },
});
export const CHANNELS: Operation = defineOperation({
  code: 'CH11',
  method: 'GET',
  path: '/channels',
  roles: BOTH,
  params: { locale: LOCALE, shop_id: SHOP_ID },
});
export const ADDITIONAL_FIELDS: Operation = defineOperation({
  code: 'AF01',
  method: 'GET',
  path: '/additional_fields',
  roles: BOTH,
  params: { entities: { type: 'csv' }, locale: LOCALE, shop_id: SHOP_ID },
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
});

export const ATTRIBUTES: Operation = defineOperation({
  code: 'PM11',
  method: 'GET',
  path: '/products/attributes',
  roles: BOTH,
  params: { hierarchy: { type: 'string' }, max_level: { type: 'int' }, locale: LOCALE, shop_id: SHOP_ID },
});

export const VALUE_LISTS: Operation = defineOperation({
  code: 'VL11',
  method: 'GET',
  path: '/values_lists',
  roles: BOTH,
  params: { code: { type: 'string' }, locale: LOCALE, shop_id: SHOP_ID },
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
    updated_since: { type: 'datetime' },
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
