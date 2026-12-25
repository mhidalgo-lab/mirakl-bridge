// SPDX-License-Identifier: Apache-2.0
// Mirakl JSON to flat rows (ADR-0008). Responses are read defensively: every field is optional, a wrong type becomes
// "absent", never a guess (L-033). Rows keep the identity columns on every line (L-043). Text values here are upstream
// data: they only ever reach the output inside an envelope block.

export type Json = Record<string, unknown>;

export const obj = (v: unknown): Json =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined;
export const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;
export const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);

/** Order and order line states (OR11), with what each means in our words. */
export const ORDER_STATES = [
  'STAGING',
  'WAITING_ACCEPTANCE',
  'WAITING_DEBIT',
  'WAITING_DEBIT_PAYMENT',
  'SHIPPING',
  'SHIPPED',
  'TO_COLLECT',
  'RECEIVED',
  'CLOSED',
  'REFUSED',
  'CANCELED',
] as const;
export type OrderState = (typeof ORDER_STATES)[number];

export const STATE_MEANING: Readonly<Record<string, string>> = Object.freeze({
  STAGING: 'created and held before the sellers see it (fraud check or operator validation pending)',
  WAITING_ACCEPTANCE: 'waiting for the seller to accept or refuse its lines',
  WAITING_DEBIT: 'accepted; waiting for the operator system to request the customer payment',
  WAITING_DEBIT_PAYMENT: 'payment requested; waiting for the operator system to confirm the debit',
  SHIPPING: 'accepted; waiting for the seller to ship',
  SHIPPED: 'shipped by the seller; waiting for receipt',
  TO_COLLECT: 'ready for the customer to collect',
  RECEIVED: 'received by the customer',
  CLOSED: 'finished (received, or fully refunded or cancelled after shipping)',
  REFUSED: 'refused by the seller, or not accepted in time',
  CANCELED: 'cancelled before shipping (customer, operator, payment failure)',
  INCIDENT_OPEN: 'an incident is open on the line',
  REFUNDED: 'the line was refunded',
});

/** States after which nothing more is expected to happen. */
export const FINAL_STATES: ReadonlySet<string> = new Set(['CLOSED', 'REFUSED', 'CANCELED', 'RECEIVED']);

export const SHIPMENT_STATES = [
  'SHIPPING',
  'READY_FOR_PICK_UP',
  'SHIPMENT_PREPARED',
  'SHIPPED',
  'TO_COLLECT',
  'RECEIVED',
  'CANCELED',
  'CLOSED',
] as const;

export interface OrderRow {
  readonly order_id: string | undefined;
  readonly commercial_id: string | undefined;
  readonly shop_id: number | undefined;
  readonly shop_name: string | undefined;
  readonly state: string | undefined;
  readonly state_reason: string | undefined;
  readonly created: string | undefined;
  readonly updated: string | undefined;
  readonly lines: number;
  readonly total_price: number | undefined;
  readonly currency: string | undefined;
  readonly customer_debited: string | undefined;
  readonly shipping_deadline: string | undefined;
  readonly has_incident: boolean | undefined;
}

export function orderRow(o: unknown): OrderRow {
  const r = obj(o);
  const lines = arr(r['order_lines']);
  const incidentLine = lines.some((l) => str(obj(l)['order_line_state']) === 'INCIDENT_OPEN');
  return {
    order_id: str(r['order_id']),
    commercial_id: str(r['commercial_id']),
    shop_id: num(r['shop_id']),
    shop_name: str(r['shop_name']),
    state: str(r['order_state']),
    state_reason: str(r['order_state_reason_code']),
    created: str(r['created_date']),
    updated: str(r['last_updated_date']),
    lines: lines.length,
    total_price: num(r['total_price']),
    currency: str(r['currency_iso_code']),
    customer_debited: str(r['customer_debited_date']),
    shipping_deadline: str(r['shipping_deadline']),
    has_incident: bool(r['has_incident']) ?? (incidentLine ? true : undefined),
  };
}

export const ORDER_COLUMNS: readonly string[] = [
  'order_id',
  'commercial_id',
  'shop_id',
  'shop_name',
  'state',
  'created',
  'lines',
  'total_price',
  'currency',
];

export interface OrderLineRow {
  readonly order_id: string | undefined;
  readonly line_id: string | undefined;
  readonly state: string | undefined;
  readonly state_reason: string | undefined;
  readonly product_sku: string | undefined;
  readonly offer_sku: string | undefined;
  readonly offer_id: number | undefined;
  readonly title: string | undefined;
  readonly quantity: number | undefined;
  readonly price: number | undefined;
  readonly shipped: string | undefined;
  readonly received: string | undefined;
  readonly refunds: number;
  readonly cancellations: number;
}

export function orderLineRows(o: unknown): OrderLineRow[] {
  const r = obj(o);
  const orderId = str(r['order_id']);
  return arr(r['order_lines']).map((l) => {
    const line = obj(l);
    return {
      order_id: orderId,
      line_id: str(line['order_line_id']),
      state: str(line['order_line_state']),
      state_reason: str(line['order_line_state_reason_code']),
      product_sku: str(line['product_sku']),
      offer_sku: str(line['offer_sku']),
      offer_id: num(line['offer_id']),
      title: str(line['product_title']),
      quantity: num(line['quantity']),
      price: num(line['price']),
      shipped: str(line['shipped_date']),
      received: str(line['received_date']),
      refunds: arr(line['refunds']).length,
      cancellations: arr(line['cancelations']).length,
    };
  });
}

export const ORDER_LINE_COLUMNS: readonly string[] = [
  'order_id',
  'line_id',
  'state',
  'state_reason',
  'product_sku',
  'offer_sku',
  'title',
  'quantity',
  'price',
  'refunds',
  'cancellations',
];

/**
 * The customer of an order: personal data, only ever built when the connection turns customer data on (ADR-0013).
 * Field names follow OR11 (`customer`, `billing_address`, `shipping_address`, `customer_notification_email`).
 */
export interface CustomerRow {
  readonly order_id: string | undefined;
  readonly customer_id: string | undefined;
  readonly name: string | undefined;
  readonly email: string | undefined;
  readonly shipping_name: string | undefined;
  readonly shipping_street: string | undefined;
  readonly shipping_zip: string | undefined;
  readonly shipping_city: string | undefined;
  readonly shipping_country: string | undefined;
  readonly shipping_phone: string | undefined;
  readonly billing_city: string | undefined;
  readonly billing_country: string | undefined;
}

const joined = (...parts: Array<string | undefined>): string | undefined => {
  const kept = parts.filter((p): p is string => p !== undefined && p.trim() !== '');
  return kept.length > 0 ? kept.join(' ') : undefined;
};

export function customerRow(o: unknown): CustomerRow {
  const r = obj(o);
  const c = obj(r['customer']);
  const ship = obj(c['shipping_address']);
  const bill = obj(c['billing_address']);
  return {
    order_id: str(r['order_id']),
    customer_id: str(c['customer_id']),
    name: joined(str(c['firstname']), str(c['lastname'])),
    email: str(r['customer_notification_email']),
    shipping_name: joined(str(ship['firstname']), str(ship['lastname'])),
    shipping_street: joined(str(ship['street_1']), str(ship['street_2'])),
    shipping_zip: str(ship['zip_code']),
    shipping_city: str(ship['city']),
    shipping_country: str(ship['country_iso_code']) ?? str(ship['country']),
    shipping_phone: str(ship['phone']),
    billing_city: str(bill['city']),
    billing_country: str(bill['country_iso_code']) ?? str(bill['country']),
  };
}

export const CUSTOMER_COLUMNS: readonly string[] = [
  'order_id',
  'customer_id',
  'name',
  'email',
  'shipping_street',
  'shipping_zip',
  'shipping_city',
  'shipping_country',
  'shipping_phone',
];

export interface ShipmentRow {
  readonly shipment_id: string | undefined;
  readonly order_id: string | undefined;
  readonly state: string | undefined;
  readonly debit_state: string | undefined;
  readonly created: string | undefined;
  readonly shipped: string | undefined;
  readonly carrier: string | undefined;
  readonly tracking_number: string | undefined;
  readonly lines: number;
  readonly quantity: number;
}

export function shipmentRow(s: unknown): ShipmentRow {
  const r = obj(s);
  const tracking = obj(r['tracking']);
  const lines = arr(r['shipment_lines']);
  return {
    shipment_id: str(r['id']),
    order_id: str(r['order_id']),
    state: str(r['status']),
    debit_state: str(r['status_customer_debit']),
    created: str(r['created_date']),
    shipped: str(r['shipped_date']),
    carrier: str(tracking['carrier_code']) ?? str(tracking['carrier_name']),
    tracking_number: str(tracking['tracking_number']),
    lines: lines.length,
    quantity: lines.reduce<number>((n, l) => n + (num(obj(l)['quantity']) ?? 0), 0),
  };
}

export const SHIPMENT_COLUMNS: readonly string[] = [
  'shipment_id',
  'order_id',
  'state',
  'debit_state',
  'shipped',
  'carrier',
  'tracking_number',
  'quantity',
];

export interface ShopRow {
  readonly shop_id: number | undefined;
  readonly shop_name: string | undefined;
  readonly state: string | undefined;
  readonly created: string | undefined;
  readonly last_updated: string | undefined;
  readonly offers: number | undefined;
  readonly approval_rate: number | undefined;
  readonly grade: number | undefined;
  readonly premium: boolean | undefined;
  readonly channels: string | undefined;
}

export function shopRow(s: unknown): ShopRow {
  const r = obj(s);
  const channels = arr(r['channels'])
    .map(str)
    .filter((c): c is string => c !== undefined);
  return {
    shop_id: num(r['shop_id']),
    shop_name: str(r['shop_name']),
    state: str(r['shop_state']),
    created: str(r['date_created']),
    last_updated: str(r['last_updated_date']),
    offers: num(r['offers_count']),
    approval_rate: num(r['approval_rate']),
    grade: num(r['grade']),
    premium: bool(r['premium']),
    channels: channels.length > 0 ? channels.join(', ') : undefined,
  };
}

export const SHOP_COLUMNS: readonly string[] = [
  'shop_id',
  'shop_name',
  'state',
  'offers',
  'approval_rate',
  'grade',
  'premium',
  'channels',
];

export interface OfferRow {
  readonly product_sku: string | undefined;
  readonly offer_id: number | undefined;
  readonly offer_sku: string | undefined;
  readonly shop_id: number | undefined;
  readonly shop_name: string | undefined;
  readonly active: boolean | undefined;
  readonly state: string | undefined;
  readonly price: number | undefined;
  readonly currency: string | undefined;
  readonly quantity: number | undefined;
  readonly leadtime_to_ship: number | undefined;
  readonly channels: string | undefined;
  readonly inactivity_reasons: string | undefined;
}

export function offerRow(o: unknown, productSku?: string): OfferRow {
  const r = obj(o);
  const pricing = obj(r['applicable_pricing']);
  const channels = arr(r['channels'])
    .map(str)
    .filter((c): c is string => c !== undefined);
  const reasons = arr(r['inactivity_reasons'])
    .map((x) => str(x) ?? str(obj(x)['code']))
    .filter((x): x is string => x !== undefined);
  return {
    product_sku: productSku ?? str(r['product_sku']),
    offer_id: num(r['offer_id']),
    offer_sku: str(r['shop_sku']) ?? str(r['sku']),
    shop_id: num(r['shop_id']),
    shop_name: str(r['shop_name']),
    active: bool(r['active']),
    state: str(r['state_code']),
    price: num(pricing['price']) ?? num(r['price']),
    currency: str(r['currency_iso_code']),
    quantity: num(r['quantity']),
    leadtime_to_ship: num(r['leadtime_to_ship']),
    channels: channels.length > 0 ? channels.join(', ') : undefined,
    inactivity_reasons: reasons.length > 0 ? reasons.join(', ') : undefined,
  };
}

export const OFFER_COLUMNS: readonly string[] = [
  'product_sku',
  'offer_id',
  'shop_id',
  'shop_name',
  'active',
  'state',
  'price',
  'currency',
  'quantity',
  'inactivity_reasons',
];

/** A label from `label` or the first of `label_translations`. */
export function label(r: Json): string | undefined {
  return str(r['label']) ?? str(obj(arr(r['label_translations'])[0])['value']);
}

/** Top-level scalar fields of an object, plus one level of nested scalars as `parent.child`, as setting/value rows. */
export function scalarRows(
  value: unknown,
  maxRows = 80,
): Array<{ field: string; value: string | number | boolean }> {
  const out: Array<{ field: string; value: string | number | boolean }> = [];
  const visit = (o: Json, prefix: string, depth: number) => {
    for (const [k, v] of Object.entries(o)) {
      if (out.length >= maxRows) return;
      const key = prefix === '' ? k : `${prefix}.${k}`;
      if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
        out.push({ field: key, value: v });
      else if (depth === 0 && v !== null && typeof v === 'object' && !Array.isArray(v))
        visit(v as Json, key, 1);
    }
  };
  visit(obj(value), '', 0);
  return out;
}

/** Case-insensitive "contains" over the given fields of a row. */
export function matches(row: object, fields: readonly string[], needle: string | undefined): boolean {
  if (needle === undefined || needle === '') return true;
  const n = needle.toLowerCase();
  return fields.some((f) => {
    const v = (row as Record<string, unknown>)[f];
    return typeof v === 'string' && v.toLowerCase().includes(n);
  });
}
