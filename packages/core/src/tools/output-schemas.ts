// SPDX-License-Identifier: Apache-2.0
// The shape of every tool's `structuredContent` (ADR-0041), recorded in the public contract. They are
// not sent to clients: `tools/list` has a size budget. Schemas are open (a new field never breaks a client) and say only what always holds: a field Mirakl may
// leave out is optional, and a list of states or codes is text, not an enumeration, because instances add their own.
// The test harness compares every result with the closed form of these schemas, so a field missing here fails a test.
import { z } from 'zod';
import type { OutputSchema } from '../tool.ts';

const text = z.string().optional();
const number = z.number().optional();
const flag = z.boolean().optional();
const id = z.union([z.number(), z.string()]).optional();
const scalar = z.union([z.string(), z.number(), z.boolean()]).optional();
const row = <S extends z.ZodRawShape>(shape: S) => z.looseObject(shape);
const rows = <S extends z.ZodRawShape>(shape: S) => z.array(z.looseObject(shape)).optional();

/** Every result: our notes, and for each list that was cut, the rows it holds and the rows there were (ADR-0037). */
const common = {
  notes: z.array(z.string()).optional(),
  truncated: z.record(z.string(), z.looseObject({ shown: z.number(), total: z.number() })).optional(),
};
const connection = z.string();
const nextCursor = text;
const totalCount = number;
const backofficeLinks = rows({ id: z.string(), url: z.string() });

/** A read tool's result on one connection. */
const result = <S extends z.ZodRawShape>(shape: S) => z.looseObject({ connection, ...common, ...shape });
/**
 * A result of a tool with a `shop_name` argument. When several shops match the name, `ambiguous` is true, `items` are
 * the shops to choose from and nothing else was read: so every other field is optional.
 */
const shopNamed = <S extends z.ZodRawShape>(shape: S) => result({ ambiguous: flag, ...shape });

const fields = rows({ field: z.string(), value: scalar });
const coverage = rows({ part: z.string(), tool: z.string(), status: z.string(), detail: z.string() });

const order = {
  order_id: text,
  commercial_id: text,
  shop_id: number,
  shop_name: text,
  state: text,
  state_reason: text,
  created: text,
  updated: text,
  lines: number,
  total_price: number,
  currency: text,
  customer_debited: text,
  shipping_deadline: text,
  has_incident: flag,
};
const shipment = {
  shipment_id: text,
  order_id: text,
  state: text,
  debit_state: text,
  created: text,
  shipped: text,
  carrier: text,
  tracking_number: text,
  lines: number,
  quantity: number,
};
const orderReturn = {
  return_id: text,
  rma: text,
  state: text,
  order_id: text,
  commercial_id: text,
  reason_code: text,
  rejection_reason_code: text,
  description: text,
  created: text,
  updated: text,
  lines: number,
  quantity: number,
  carrier: text,
  tracking_number: text,
};
const offer = {
  product_sku: text,
  offer_id: number,
  offer_sku: text,
  shop_id: number,
  shop_name: text,
  active: flag,
  state: text,
  price: number,
  currency: text,
  quantity: number,
  leadtime_to_ship: number,
  channels: text,
  inactivity_reasons: text,
};

export const whoamiOutput: OutputSchema = z.looseObject({
  ...common,
  version: z.string(),
  connection: row({
    connection: z.string(),
    instance: z.string(),
    role: z.string(),
    auth: z.string(),
    credential: z.string(),
    customerData: z.string(),
    accounting: z.string(),
    writes: z.string(),
    tokenUrl: text,
    shopId: text,
    locale: text,
    shops: text,
  }),
  connections: z.array(
    row({ name: z.string(), instance: z.string(), role: z.string(), auth: z.string(), default: z.boolean() }),
  ),
  check: row({
    status: z.string(),
    health: text,
    platformVersion: text,
    authenticated: text,
    shopId: text,
    shopState: text,
    code: text,
  }),
  tools: z.array(z.string()).optional(),
  callBudget: z.number(),
  compositeGaps: z.array(row({ tool: z.string(), missing: z.array(z.string()) })),
  hiddenByBudget: z.array(z.string()),
  budgetReason: text,
  writes: row({
    on: z.boolean(),
    experimental: z.boolean(),
    approvalPolicy: z.string(),
    approval: z.string(),
    remainingToday: number,
    remainingDeploymentToday: number,
  }).optional(),
  quota: rows({
    metric: z.string(),
    period: z.string(),
    limit: z.number(),
    remaining: z.number(),
    resetsAt: z.string(),
  }),
});

export const searchOrdersOutput: OutputSchema = shopNamed({
  // The customer fields only when customer data is on (ADR-0013).
  items: rows({ ...order, customer_id: text, customer_name: text }),
  totalCount,
  nextCursor,
});

export const getOrderOutput: OutputSchema = result({
  orders: z.array(row(order)),
  lines: z.array(
    row({
      order_id: text,
      line_id: text,
      state: text,
      state_reason: text,
      product_sku: text,
      offer_sku: text,
      offer_id: number,
      title: text,
      quantity: number,
      price: number,
      shipped: text,
      received: text,
      refunds: number,
      cancellations: number,
    }),
  ),
  incidents: z.array(
    row({ order_id: text, line_id: text, state: text, reason_code: text, reason_label: text }),
  ),
  refunds: z.array(
    row({
      order_id: text,
      line_id: text,
      refund_id: text,
      amount: number,
      shipping_amount: number,
      quantity: number,
      reason_code: text,
      state: text,
      created: text,
      transaction_date: text,
    }),
  ),
  cancellations: z.array(
    row({
      order_id: text,
      line_id: text,
      cancellation_id: text,
      amount: number,
      quantity: number,
      reason_code: text,
      created: text,
    }),
  ),
  customFields: z.array(
    row({
      order_id: text,
      line_id: text,
      scope: text,
      code: text,
      label: text,
      type: text,
      value: text,
    }),
  ),
  customerData: z.string(),
  customers: rows({
    order_id: text,
    customer_id: text,
    name: text,
    email: text,
    shipping_name: text,
    shipping_street: text,
    shipping_zip: text,
    shipping_city: text,
    shipping_country: text,
    shipping_phone: text,
    billing_city: text,
    billing_country: text,
  }),
  shipments: rows(shipment),
  shipmentsAvailable: flag,
  documents: rows({
    order_id: text,
    document_id: text,
    type: text,
    file_name: text,
    size_bytes: number,
    uploaded: text,
  }),
  documentsAvailable: flag,
  returns: rows(orderReturn),
  returnsAvailable: flag,
  backofficeLinks,
});

export const listShipmentsOutput: OutputSchema = result({
  items: z.array(row(shipment)),
  available: z.boolean(),
  nextCursor,
});

export const listReturnsOutput: OutputSchema = result({
  items: z.array(row(orderReturn)),
  available: z.boolean(),
  nextCursor,
});

export const diagnoseOrderOutput: OutputSchema = result({
  checks: z.array(row({ order_id: z.string(), check: z.string(), status: z.string(), detail: z.string() })),
  counts: row({ fail: z.number(), attention: z.number(), unknown: z.number(), pass: z.number() }),
});

export const listShopsOutput: OutputSchema = result({
  items: z.array(
    row({
      shop_id: number,
      shop_name: text,
      state: text,
      created: text,
      last_updated: text,
      offers: number,
      approval_rate: number,
      grade: number,
      premium: flag,
      channels: text,
    }),
  ),
  totalCount,
  nextCursor,
});

export const getShopOutput: OutputSchema = shopNamed({
  // Only with `ambiguous`: the shops that match the name.
  items: rows({ shop_id: number, shop_name: text }),
  shop: row({
    shop_id: number,
    shop_name: text,
    state: text,
    suspension_type: text,
    closed_from: text,
    closed_to: text,
    kyc_status: text,
    premium: flag,
    created: text,
    approval_rate: number,
    approval_delay_hours: number,
    message_response_delay_hours: number,
    grade: number,
    evaluations_count: number,
    offers_count: number,
    orders_count: number,
  }).optional(),
  documents: rows({ document_id: text, type: text, file_name: text, uploaded: text }),
  documentsAvailable: flag,
  backofficeLinks,
});

export const getProductOffersOutput: OutputSchema = shopNamed({ items: rows(offer) });

export const getOfferOutput: OutputSchema = result({ offer: row(offer), fields, backofficeLinks });

export const listOffersOutput: OutputSchema = shopNamed({
  items: rows({ ...offer, updated: text }),
  totalCount,
  nextCursor,
  rowsRead: number,
  rowsMatched: number,
  rowsShown: number,
  exportTruncated: flag,
  unparsedPrices: number,
});

export const listHierarchiesOutput: OutputSchema = result({
  items: z.array(row({ code: text, label: text, level: number, parent_code: text })),
});

export const listProductAttributesOutput: OutputSchema = result({
  items: z.array(
    row({
      code: text,
      label: text,
      type: text,
      required: flag,
      requirement_level: text,
      value_list: text,
      variant: flag,
      hierarchy: text,
    }),
  ),
});

export const listValueListsOutput: OutputSchema = result({
  // With `code`: the values of the list. Without: the lists, each with its number of values.
  items: z.array(row({ list: text, code: text, label: text, values: number })),
});

export const listReferenceDataOutput: OutputSchema = result({
  kind: z.string(),
  // The fields after `label` depend on the kind.
  items: z.array(
    row({
      code: text,
      label: text,
      type: text,
      shop_right: flag,
      mandatory_tracking: flag,
      click_and_collect: flag,
      delivery_by_operator: flag,
      standard_code: text,
      tracking_url: text,
      active: flag,
      description: text,
      entity: text,
      required: flag,
      platform_default: flag,
    }),
  ),
});

export const listProductImportsOutput: OutputSchema = shopNamed({
  kind: text,
  items: rows({
    import_id: id,
    shop_id: number,
    shop_name: text,
    status: text,
    created: text,
    lines_read: number,
    lines_ok: number,
    lines_in_error: number,
    lines_with_warning: number,
    has_error_report: flag,
    has_transformation_error_report: flag,
    reason: text,
  }),
  totalCount,
  nextCursor,
});

export const getImportStatusOutput: OutputSchema = result({
  kind: z.string(),
  importId: id,
  fields,
  // Text says why there is no report to count: "not read" or "binary".
  errorReport: z.union([z.string(), z.looseObject({ lines: z.number(), shown: z.number() })]).optional(),
  backofficeLinks,
});

export const listThreadsOutput: OutputSchema = result({
  items: z.array(
    row({
      thread_id: text,
      topic: text,
      entity_type: text,
      entity_id: text,
      entity_label: text,
      messages: number,
      last_message: text,
      last_sender_type: text,
      reply_needed_since: text,
    }),
  ),
  nextCursor,
});

export const getThreadOutput: OutputSchema = result({
  threadId: z.string(),
  fields,
  participants: z.array(row({ type: text, id: text, name: text })),
  messages: z.array(
    row({
      message_id: text,
      date: text,
      sender: text,
      sender_type: text,
      recipients: text,
      body: text,
      attachments: number,
    }),
  ),
  attachments: z.array(row({ message_id: text, name: text, size: number })),
});

export const listAccountingDocumentsOutput: OutputSchema = shopNamed({
  items: rows({
    document_id: text,
    type: text,
    state: text,
    shop_id: number,
    shop_name: text,
    created: text,
    issued: text,
    due: text,
    currency: text,
    total_excl_tax: number,
    total_incl_tax: number,
    payment_state: text,
    payment_date: text,
    issuer_type: text,
  }),
  totalCount,
  nextCursor,
});

/** A count a report may not know: text ("unknown") when its part was not read. */
const count = z.union([z.number(), z.string()]).optional();

export const reportShopHealthOutput: OutputSchema = shopNamed({
  window: row({ importsSince: z.string() }).optional(),
  items: rows({
    shop_id: number,
    shop_name: text,
    state: text,
    offers: count,
    waiting_acceptance: count,
    late_shipping: count,
    open_incidents: count,
    failed_imports: count,
    score: number,
    issues: text,
    who_must_act: text,
  }),
  coverage,
  shopsWithIssues: number,
});

export const reportImportTriageOutput: OutputSchema = result({
  window: row({ since: z.string() }),
  groups: z.array(
    row({
      kind: z.string(),
      error_code: text,
      reason: z.string(),
      lines: z.number(),
      imports: z.number(),
      category: z.string(),
      who_must_act: z.string(),
      next_step: z.string(),
    }),
  ),
  items: z.array(
    row({
      kind: z.string(),
      import_id: id,
      shop_id: number,
      status: text,
      created: text,
      lines_in_error: number,
      error_report: text,
    }),
  ),
  coverage,
});

export const reportOrdersAtRiskOutput: OutputSchema = result({
  coverage,
  // `exact` false: a lower bound, because only part of the orders was read.
  counts: z.array(row({ reason: z.string(), orders: number, exact: flag, who_must_act: z.string() })),
  byShop: z.array(row({ shop_id: number, shop_name: text, reason: text, orders: number })),
  items: z.array(
    row({
      order_id: text,
      shop_id: number,
      shop_name: text,
      state: text,
      reason: z.string(),
      deadline: text,
      hours: number,
      who_must_act: z.string(),
    }),
  ),
  totalCount: z.number(),
  ordersAtRisk: row({ distinct: z.number(), atLeast: z.boolean() }),
  nextCursor,
});

export const reportWhatChangedOutput: OutputSchema = result({
  window: row({ from: z.string(), to: z.string().nullable() }),
  coverage,
  // `exact` false: a lower bound, because a part was capped or has rows without a readable date.
  counts: z.array(row({ part: z.string(), changed: z.number(), exact: z.boolean() })),
  ordersByState: z.array(row({ state: z.string(), orders: z.number() })),
  items: z.array(row({ kind: z.string(), id, shop_id: number, shop_name: text, state: text, updated: text })),
  totalCount: z.number(),
  nextCursor,
});

const change = { change: z.string(), before: scalar.nullable(), after: scalar.nullable() };

/**
 * Every write tool: what was proposed (`approval_required`), declined or sent (`done`). `readBack` is the state read
 * after the write. A write whose outcome is unknown is an error, not a result (MB_WRITE_OUTCOME_UNKNOWN).
 */
export const writeOutput: OutputSchema = z.looseObject({
  ...common,
  status: z.string(),
  approvalId: z.string(),
  operation: z.string(),
  targets: z.array(z.string()),
  approvalUrl: text,
  expiresAt: text,
  items: rows(change),
  readBack: rows(change),
});
