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
  params: { locale: LOCALE, shop_id: SHOP_ID },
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
