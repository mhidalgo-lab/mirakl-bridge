// SPDX-License-Identifier: Apache-2.0
// Calls that every tool accepts against the fake marketplace: the starting points of the argument fuzzing and of the
// "every write argument" checks. A new tool needs an entry here (fuzz-tools.test.ts fails without one).
type Args = Record<string, unknown>;

const DATES = { updated_from: '2026-11-01T00:00:00Z', updated_to: '2026-12-01T00:00:00Z' };
const CREATED = { created_from: '2026-11-01', created_to: '2026-12-01' };
const THREAD = 'a1f0c3e2-0001-4b7a-9c11-000000000001';

export const VALID_CALLS: Readonly<Record<string, readonly Args[]>> = {
  whoami: [{ probe: false }, { connection: 'seller' }],
  search_orders: [
    { order_ids: ['ORD-1001-A'], states: ['SHIPPED'], limit: 5, format: 'json' },
    { commercial_ids: ['ORD-1001'], shop_ids: [2001], product_skus: ['PRD-TENT-2P'], has_incident: false },
    { shop_name: 'Lumen', ...CREATED, ...DATES },
  ],
  get_order: [{ order_id: 'ORD-1001-A' }, { commercial_id: 'ORD-1001', include_documents: true }],
  list_shipments: [{ order_ids: ['ORD-1001-A'], states: ['SHIPPED'], ...DATES, limit: 5 }],
  list_returns: [{ commercial_id: 'ORD-1005', states: ['OPENED'], ...CREATED, ...DATES }],
  diagnose_order: [{ order_id: 'ORD-1001-A' }, { commercial_id: 'ORD-1001' }],
  list_shops: [{ shop_ids: [2001], updated_from: DATES.updated_from, limit: 5 }],
  get_shop: [{ shop_id: 2001, include_documents: true }, { shop_name: 'Pine & Pebble' }],
  get_product_offers: [{ product_skus: ['PRD-TENT-2P'], all_offers: true }],
  get_offer: [{ offer_id: 3001 }],
  list_offers: [
    { connection: 'seller', limit: 5 },
    { shop_ids: [2001], updated_from: recent() },
  ],
  list_hierarchies: [{ max_level: 2, contains: 'a' }],
  list_product_attributes: [{ contains: 'a', max_level: 1 }],
  list_value_lists: [{ code: 'colors', contains: 'a' }],
  list_reference_data: [{ kind: 'reasons', contains: 'a' }],
  list_product_imports: [{ kind: 'products' }, { kind: 'offers', shop_id: 2001 }],
  get_import_status: [
    { kind: 'products', import_id: 5002, include_error_report: true },
    { kind: 'prices', import_id: 'pri-7002', shop_id: 2002 },
  ],
  list_threads: [{ order_id: 'ORD-1004-A', needs_reply: false, updated_from: DATES.updated_from }],
  get_thread: [{ thread_id: THREAD }],
  list_accounting_documents: [{ shop_id: 2001, ...CREATED, limit: 5 }],
  report_shop_health: [{ shop_id: 2001, limit: 5, updated_from: DATES.updated_from }],
  report_import_triage: [{ kind: 'prices', shop_id: 2002, limit: 5 }],
  report_orders_at_risk: [{ shop_ids: [2001], limit: 5 }],
  report_what_changed: [{ updated_from: recent(), limit: 5 }],
  confirm_order_shipment: [{ order_id: 'ORD-1002-A' }],
  reply_to_thread: [{ thread_id: THREAD, body: 'Hello.\nWe will look.', to: ['OPERATOR'] }],
  open_order_incident: [{ order_id: 'ORD-1001-A', line_id: 'ORD-1001-A-1', reason_code: 'DAMAGED' }],
  close_order_incident: [{ order_id: 'ORD-1004-A', line_id: 'ORD-1004-A-1', reason_code: 'RESOLVED' }],
  update_offers: [{ connection: 'seller', offers: [{ offer_id: 3001, price: 150, quantity: 3 }] }],
  decide_order_lines: [
    { order_id: 'ORD-1003-A', accept_all: true },
    { order_id: 'ORD-1003-A', lines: [{ line_id: 'ORD-1003-A-1', accepted: true }] },
  ],
  update_order_tracking: [
    { order_id: 'ORD-1002-A', carrier_code: 'NORTHWIND', tracking_number: 'NW123456789' },
    {
      order_id: 'ORD-1002-A',
      carrier_name: 'Harbor Freight Co',
      carrier_url: 'https://track.carrier.example/t?n=NW1',
      tracking_number: 'NW123456789',
    },
  ],
};

/** A date inside every "recent" window, whenever the tests run. */
function recent(): string {
  return new Date(Date.now() - 86_400_000).toISOString();
}
