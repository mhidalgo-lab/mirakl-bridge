// SPDX-License-Identifier: Apache-2.0
// Per-line incidents, refunds and cancellations, order documents, custom fields and returns, read defensively like
// normalize.ts (L-033). Text values here are upstream data: they only reach the output inside an envelope block.
import { arr, type Json, label, num, obj, str } from './normalize.ts';

/** A reason code is quoted outside an envelope block only when it passes this strict pattern. */
export const REASON_CODE_RE: RegExp = /^[A-Z0-9_-]{1,40}$/;
export const safeReasonCode = (v: string | undefined): string | undefined =>
  v !== undefined && REASON_CODE_RE.test(v) ? v : undefined;

/** What stands in for customer-written text when the connection does not show customer data (ADR-0013). */
export const CUSTOMER_TEXT_HIDDEN = '(hidden: customer data off)';

/** The note that says why text is hidden and how to show it. */
export const CUSTOMER_TEXT_NOTE =
  'Customer-written text and names are hidden because customer data is off for this connection. To show them, set MB_CUSTOMER_DATA=true (environment mode) or customerData: true on the connection in MB_CONFIG, if your organisation allows it.';

const clip = (v: string | undefined, max = 200): string | undefined =>
  v === undefined ? undefined : v.length > max ? `${v.slice(0, max)}...` : v;

export interface IncidentRow {
  readonly order_id: string | undefined;
  readonly line_id: string | undefined;
  readonly state: string | undefined;
  readonly reason_code: string | undefined;
  readonly reason_label: string | undefined;
}

/** Lines in state INCIDENT_OPEN, with the reason Mirakl reports on the line. */
export function incidentRows(order: unknown): IncidentRow[] {
  const r = obj(order);
  const orderId = str(r['order_id']);
  return arr(r['order_lines'])
    .map(obj)
    .filter((l) => str(l['order_line_state']) === 'INCIDENT_OPEN')
    .map((l) => ({
      order_id: orderId,
      line_id: str(l['order_line_id']),
      state: 'INCIDENT_OPEN',
      reason_code: str(l['order_line_state_reason_code']),
      reason_label: str(l['order_line_state_reason_label']),
    }));
}

export const INCIDENT_COLUMNS: readonly string[] = [
  'order_id',
  'line_id',
  'state',
  'reason_code',
  'reason_label',
];

export interface RefundRow {
  readonly order_id: string | undefined;
  readonly line_id: string | undefined;
  readonly refund_id: string | undefined;
  readonly amount: number | undefined;
  readonly shipping_amount: number | undefined;
  readonly quantity: number | undefined;
  readonly reason_code: string | undefined;
  readonly state: string | undefined;
  readonly created: string | undefined;
  readonly transaction_date: string | undefined;
}

export function refundRows(order: unknown): RefundRow[] {
  const r = obj(order);
  const orderId = str(r['order_id']);
  return arr(r['order_lines']).flatMap((l) => {
    const line = obj(l);
    return arr(line['refunds']).map((x) => {
      const f = obj(x);
      return {
        order_id: orderId,
        line_id: str(line['order_line_id']),
        refund_id: str(f['id']),
        amount: num(f['amount']),
        shipping_amount: num(f['shipping_amount']),
        quantity: num(f['quantity']),
        reason_code: str(f['reason_code']),
        state: str(f['state']),
        created: str(f['created_date']),
        transaction_date: str(f['transaction_date']),
      };
    });
  });
}

export const REFUND_COLUMNS: readonly string[] = [
  'order_id',
  'line_id',
  'refund_id',
  'amount',
  'shipping_amount',
  'quantity',
  'reason_code',
  'state',
  'created',
];

export interface CancellationRow {
  readonly order_id: string | undefined;
  readonly line_id: string | undefined;
  readonly cancellation_id: string | undefined;
  readonly amount: number | undefined;
  readonly quantity: number | undefined;
  readonly reason_code: string | undefined;
  readonly created: string | undefined;
}

/** Mirakl spells the field `cancelations` (one l). */
export function cancellationRows(order: unknown): CancellationRow[] {
  const r = obj(order);
  const orderId = str(r['order_id']);
  return arr(r['order_lines']).flatMap((l) => {
    const line = obj(l);
    return arr(line['cancelations']).map((x) => {
      const c = obj(x);
      return {
        order_id: orderId,
        line_id: str(line['order_line_id']),
        cancellation_id: str(c['id']),
        amount: num(c['amount']),
        quantity: num(c['quantity']),
        reason_code: str(c['reason_code']),
        created: str(c['created_date']),
      };
    });
  });
}

export const CANCELLATION_COLUMNS: readonly string[] = [
  'order_id',
  'line_id',
  'cancellation_id',
  'amount',
  'quantity',
  'reason_code',
  'created',
];

// ---- Order documents (OR72): metadata only ---------------------------------------------------------------------------

export interface DocumentRow {
  readonly order_id: string | undefined;
  readonly document_id: string | undefined;
  readonly type: string | undefined;
  readonly file_name: string | undefined;
  readonly size_bytes: number | undefined;
  readonly uploaded: string | undefined;
}

/** Only these fields are ever read: no content, no download link. */
export function documentRow(d: unknown, showCustomerText = false): DocumentRow {
  const r = obj(d);
  return {
    order_id: str(r['order_id']),
    document_id: str(r['id']),
    type: str(r['type']),
    // A file name often holds the customer's name (an invoice copy): hidden unless customer data is on.
    file_name:
      str(r['file_name']) === undefined
        ? undefined
        : showCustomerText
          ? clip(str(r['file_name']))
          : CUSTOMER_TEXT_HIDDEN,
    size_bytes: num(r['file_size']),
    uploaded: str(r['date_uploaded']),
  };
}

export const DOCUMENT_COLUMNS: readonly string[] = [
  'order_id',
  'document_id',
  'type',
  'file_name',
  'size_bytes',
  'uploaded',
];

// ---- Custom fields (AF01 definitions, values on OR11) ----------------------------------------------------------------

export interface FieldDefinition {
  readonly code?: string | undefined;
  readonly label?: string | undefined;
  readonly entity?: string | undefined;
  readonly type?: string | undefined;
}

/** The AF01 row shape, shared with list_reference_data (same cache entry). */
export function fieldDefinitionRow(r: Json): Record<string, string | boolean | undefined> {
  return {
    code: str(r['code']),
    label: label(r),
    entity: str(r['entity']),
    type: str(r['type']),
    required: typeof r['required'] === 'boolean' ? r['required'] : undefined,
  };
}

export interface CustomFieldRow {
  readonly order_id: string | undefined;
  readonly line_id: string | undefined;
  readonly scope: 'order' | 'line';
  readonly code: string | undefined;
  readonly label: string | undefined;
  readonly type: string | undefined;
  readonly value: string | undefined;
}

/** A custom field value as text: scalars as-is, a list joined, anything else absent. */
function fieldValue(raw: Json): string | undefined {
  const v = raw['value'];
  if (typeof v === 'boolean') return String(v);
  const list = Array.isArray(v) ? v.map(str).filter((x): x is string => x !== undefined) : undefined;
  if (list !== undefined) return list.length > 0 ? clip(list.join(', ')) : undefined;
  return clip(str(v));
}

/**
 * Custom field values of an order and of its lines, decoded against the definitions (label and type). A field with no
 * definition keeps its code; a field whose value key is absent shows no value.
 */
export function customFieldRows(order: unknown, defs: readonly FieldDefinition[]): CustomFieldRow[] {
  const r = obj(order);
  const orderId = str(r['order_id']);
  const find = (code: string | undefined, entity: string) =>
    defs.find((d) => d.code === code && d.entity === entity) ?? defs.find((d) => d.code === code);
  const row = (x: unknown, scope: 'order' | 'line', lineId?: string): CustomFieldRow => {
    const f = obj(x);
    const code = str(f['code']);
    const def = find(code, scope === 'order' ? 'ORDER' : 'ORDER_LINE');
    return {
      order_id: orderId,
      line_id: lineId,
      scope,
      code,
      label: def?.label,
      type: def?.type ?? str(f['type']),
      value: fieldValue(f),
    };
  };
  return [
    ...arr(r['order_additional_fields']).map((x) => row(x, 'order')),
    ...arr(r['order_lines']).flatMap((l) => {
      const line = obj(l);
      return arr(line['order_line_additional_fields']).map((x) => row(x, 'line', str(line['order_line_id'])));
    }),
  ];
}

export const CUSTOM_FIELD_COLUMNS: readonly string[] = [
  'order_id',
  'line_id',
  'scope',
  'code',
  'label',
  'type',
  'value',
];

// ---- Returns (RT11) --------------------------------------------------------------------------------------------------

export interface ReturnRow {
  readonly return_id: string | undefined;
  readonly rma: string | undefined;
  readonly state: string | undefined;
  readonly order_id: string | undefined;
  readonly commercial_id: string | undefined;
  readonly reason_code: string | undefined;
  readonly rejection_reason_code: string | undefined;
  readonly description: string | undefined;
  readonly created: string | undefined;
  readonly updated: string | undefined;
  readonly lines: number;
  readonly quantity: number;
  readonly carrier: string | undefined;
  readonly tracking_number: string | undefined;
}

/**
 * One return as a row. The description is written by the customer, so it is shown only when `showCustomerText` is
 * true (the connection turned customer data on); otherwise it is replaced by a marker. Fails closed.
 */
export function returnRow(x: unknown, showCustomerText = false): ReturnRow {
  const r = obj(x);
  const lines = arr(r['return_lines']);
  const tracking = obj(r['tracking']);
  return {
    return_id: str(r['id']),
    rma: str(r['rma']),
    state: str(r['state']),
    order_id: str(r['order_id']),
    commercial_id: str(r['order_commercial_id']),
    reason_code: str(r['reason_code']),
    rejection_reason_code: str(r['rejection_reason_code']),
    description:
      str(r['description']) === undefined
        ? undefined
        : showCustomerText
          ? clip(str(r['description']))
          : CUSTOMER_TEXT_HIDDEN,
    created: str(r['date_created']),
    updated: str(r['last_updated']),
    lines: lines.length,
    quantity: lines.reduce<number>((n, l) => n + (num(obj(l)['quantity']) ?? 0), 0),
    carrier: str(tracking['carrier_code']) ?? str(tracking['carrier_name']),
    tracking_number: str(tracking['tracking_number']),
  };
}

export const RETURN_COLUMNS: readonly string[] = [
  'return_id',
  'rma',
  'state',
  'order_id',
  'commercial_id',
  'reason_code',
  'description',
  'created',
  'updated',
  'quantity',
  'tracking_number',
];
