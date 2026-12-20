// SPDX-License-Identifier: Apache-2.0
// A synthetic marketplace: "Harbor Lane Market", an invented operator with three invented shops. Every name, id and
// value here is made up for tests and examples; none comes from a real marketplace.

export const FAKE_API_BASE = 'https://harbor-lane.mirakl.net/api';
export const FAKE_OPERATOR_KEY = 'op-key-7f3c9a1e5b2d4c6f8a0b';
export const FAKE_SELLER_KEY = 'shop-key-2001-9d8c7b6a5f4e3d2c';
export const FAKE_CLIENT_ID = 'harbor-lane-client';
export const FAKE_CLIENT_SECRET = 'client-secret-5e4d3c2b1a09f8e7';
export const FAKE_TOKEN_URL = 'https://auth.mirakl.net/oauth/token';
export const FAKE_ACCESS_TOKEN = 'access-token-1a2b3c4d5e6f7a8b';

export interface FakeShop {
  readonly shop_id: number;
  readonly shop_name: string;
  readonly shop_state: string;
  readonly offers_count: number;
  readonly approval_rate: number;
  /** Often absent on real instances (spike): kept on some shops only. */
  readonly grade?: number;
  readonly date_created: string;
  readonly premium: boolean;
  readonly channels: readonly string[];
  readonly last_updated_date: string;
  /** KPIs (documented shop fields): seconds, counts. */
  readonly approval_delay?: number;
  readonly order_messages_response_delay?: number;
  readonly evaluations_count?: number;
  readonly orders_count?: number;
  readonly suspension_type?: string;
  readonly closed_from?: string;
  readonly kyc?: { readonly status: string };
}

/**
 * Fields the shop APIs (S20, A01) return that no tool may show: bank, billing and contact details. Invented values;
 * tests assert they never reach an output.
 */
export const SHOP_PRIVATE_FIELDS: Readonly<Record<string, unknown>> = {
  payment_details: { type: 'IBAN', iban: 'XX00HARBOR000000000042', bic: 'HARBXXAA', owner: 'Ledger Keeper' },
  billing_information: { street: '9 Ledger Row', city: 'Lantern Bay', zip_code: '99042' },
  contact_informations: {
    email: 'ops.desk@pine-pebble.example',
    phone: '+00 555 0142',
    web_site: 'pine-pebble.example',
  },
};

export const SHOPS: readonly FakeShop[] = [
  {
    shop_id: 2001,
    date_created: '2025-03-14T09:00:00Z',
    shop_name: 'Pine & Pebble Outfitters',
    shop_state: 'OPEN',
    offers_count: 3,
    approval_rate: 98.5,
    grade: 4.7,
    premium: true,
    channels: ['WEB', 'APP'],
    last_updated_date: '2026-11-02T09:00:00Z',
    approval_delay: 3_600,
    order_messages_response_delay: 7_200,
    evaluations_count: 42,
    orders_count: 310,
    kyc: { status: 'APPROVED' },
  },
  {
    shop_id: 2002,
    date_created: '2025-06-02T09:00:00Z',
    shop_name: 'Lumen Home Goods',
    shop_state: 'OPEN',
    offers_count: 2,
    approval_rate: 91,
    grade: 4.1,
    premium: false,
    channels: ['WEB'],
    last_updated_date: '2026-10-20T15:30:00Z',
    approval_delay: 21_600,
    order_messages_response_delay: 86_400,
    evaluations_count: 12,
    orders_count: 95,
  },
  {
    shop_id: 2003,
    date_created: '2026-01-20T09:00:00Z',
    shop_name: 'Quiet Fern Studio',
    shop_state: 'SUSPENDED',
    offers_count: 0,
    approval_rate: 62,
    premium: false,
    channels: ['WEB'],
    last_updated_date: '2026-09-01T08:00:00Z',
    suspension_type: 'MANUAL',
    closed_from: '2026-08-31T22:00:00Z',
    kyc: { status: 'REFUSED' },
  },
];

const line = (
  id: string,
  state: string,
  sku: string,
  offerId: number,
  title: string,
  qty: number,
  price: number,
  extra: Record<string, unknown> = {},
) => ({
  order_line_id: id,
  order_line_state: state,
  product_sku: sku,
  offer_sku: `${sku}-S`,
  offer_id: offerId,
  product_title: title,
  quantity: qty,
  price,
  refunds: [],
  cancelations: [],
  ...extra,
});

/** Orders: ORD-1001 split across two shops; others cover the states the diagnosis checks. */
export const ORDERS: readonly Record<string, unknown>[] = [
  {
    order_id: 'ORD-1001-A',
    commercial_id: 'ORD-1001',
    customer_notification_email: 'robin.quill@example.com',
    customer: {
      customer_id: 'C-501',
      firstname: 'Robin',
      lastname: 'Quill',
      shipping_address: {
        firstname: 'Robin',
        lastname: 'Quill',
        street_1: '14 Lantern Row',
        zip_code: '90210',
        city: 'Brookhaven',
        country_iso_code: 'USA',
        country: 'United States',
        phone: '+1 555 0101',
      },
      billing_address: { firstname: 'Robin', lastname: 'Quill', city: 'Brookhaven', country_iso_code: 'USA' },
    },
    shop_id: 2001,
    shop_name: 'Pine & Pebble Outfitters',
    order_state: 'SHIPPED',
    created_date: '2026-11-20T10:00:00Z',
    last_updated_date: '2026-11-22T12:00:00Z',
    customer_debited_date: '2026-11-20T11:00:00Z',
    total_price: 189.9,
    currency_iso_code: 'USD',
    has_incident: false,
    has_invoice: true,
    order_additional_fields: [
      { code: 'gift_wrap', type: 'BOOLEAN', value: true },
      { code: 'delivery_note', type: 'STRING', value: 'Leave at the blue door' },
    ],
    order_lines: [
      line('ORD-1001-A-1', 'SHIPPED', 'PRD-TENT-2P', 3001, 'Two-person trail tent', 1, 159.9, {
        shipped_date: '2026-11-22T12:00:00Z',
        order_line_additional_fields: [{ code: 'engraving', type: 'STRING', value: 'Trail ready' }],
      }),
      line('ORD-1001-A-2', 'SHIPPED', 'PRD-STAKE-8', 3002, 'Aluminium tent stakes (8)', 1, 30, {
        shipped_date: '2026-11-22T12:00:00Z',
        refunds: [
          {
            id: 'rf-0001',
            amount: 30,
            shipping_amount: 0,
            quantity: 1,
            reason_code: 'CUSTOMER_REQUEST',
            state: 'REFUNDED',
            created_date: '2026-11-24T09:00:00Z',
            transaction_date: '2026-11-24T10:00:00Z',
          },
        ],
      }),
    ],
  },
  {
    order_id: 'ORD-1001-B',
    commercial_id: 'ORD-1001',
    customer_notification_email: 'robin.quill@example.com',
    customer: {
      customer_id: 'C-501',
      firstname: 'Robin',
      lastname: 'Quill',
      shipping_address: {
        firstname: 'Robin',
        lastname: 'Quill',
        street_1: '14 Lantern Row',
        zip_code: '90210',
        city: 'Brookhaven',
        country_iso_code: 'USA',
        country: 'United States',
        phone: '+1 555 0101',
      },
      billing_address: { firstname: 'Robin', lastname: 'Quill', city: 'Brookhaven', country_iso_code: 'USA' },
    },
    shop_id: 2002,
    shop_name: 'Lumen Home Goods',
    order_state: 'WAITING_DEBIT_PAYMENT',
    created_date: '2026-11-20T10:00:00Z',
    last_updated_date: '2026-11-20T10:30:00Z',
    total_price: 45,
    currency_iso_code: 'USD',
    has_incident: false,
    order_lines: [
      line('ORD-1001-B-1', 'WAITING_DEBIT_PAYMENT', 'PRD-LAMP-01', 3101, 'Ceramic table lamp', 1, 45),
    ],
  },
  {
    order_id: 'ORD-1002-A',
    commercial_id: 'ORD-1002',
    customer_notification_email: 'sam.fairweather@example.com',
    customer: {
      customer_id: 'C-502',
      firstname: 'Sam',
      lastname: 'Fairweather',
      shipping_address: {
        firstname: 'Sam',
        lastname: 'Fairweather',
        street_1: '8 Orchard Lane',
        zip_code: '10001',
        city: 'Millbrook',
        country_iso_code: 'USA',
        country: 'United States',
        phone: '+1 555 0102',
      },
      billing_address: {
        firstname: 'Sam',
        lastname: 'Fairweather',
        city: 'Millbrook',
        country_iso_code: 'USA',
      },
    },
    shop_id: 2001,
    shop_name: 'Pine & Pebble Outfitters',
    order_state: 'SHIPPING',
    created_date: '2026-11-25T08:00:00Z',
    last_updated_date: '2026-11-25T09:00:00Z',
    customer_debited_date: '2026-11-25T08:30:00Z',
    shipping_deadline: '2026-11-27T08:00:00Z',
    total_price: 30,
    currency_iso_code: 'USD',
    has_incident: false,
    order_lines: [line('ORD-1002-A-1', 'SHIPPING', 'PRD-STAKE-8', 3002, 'Aluminium tent stakes (8)', 1, 30)],
  },
  {
    order_id: 'ORD-1003-A',
    commercial_id: 'ORD-1003',
    customer_notification_email: 'ada.pennywhistle@example.com',
    customer: {
      customer_id: 'C-503',
      firstname: 'Ada',
      lastname: 'Pennywhistle',
      shipping_address: {
        firstname: 'Ada',
        lastname: 'Pennywhistle',
        street_1: '22 Harbor Street',
        zip_code: '30301',
        city: 'Seaview',
        country_iso_code: 'USA',
        country: 'United States',
        phone: '+1 555 0103',
      },
      billing_address: {
        firstname: 'Ada',
        lastname: 'Pennywhistle',
        city: 'Seaview',
        country_iso_code: 'USA',
      },
    },
    shop_id: 2002,
    shop_name: 'Lumen Home Goods',
    order_state: 'WAITING_ACCEPTANCE',
    created_date: '2026-12-10T18:00:00Z',
    last_updated_date: '2026-12-10T18:00:00Z',
    total_price: 90,
    currency_iso_code: 'USD',
    has_incident: false,
    order_lines: [
      line('ORD-1003-A-1', 'WAITING_ACCEPTANCE', 'PRD-LAMP-01', 3101, 'Ceramic table lamp', 2, 45),
    ],
  },
  {
    order_id: 'ORD-1004-A',
    commercial_id: 'ORD-1004',
    customer_notification_email: 'robin.quill@example.com',
    customer: {
      customer_id: 'C-501',
      firstname: 'Robin',
      lastname: 'Quill',
      shipping_address: {
        firstname: 'Robin',
        lastname: 'Quill',
        street_1: '14 Lantern Row',
        zip_code: '90210',
        city: 'Brookhaven',
        country_iso_code: 'USA',
        country: 'United States',
        phone: '+1 555 0101',
      },
      billing_address: { firstname: 'Robin', lastname: 'Quill', city: 'Brookhaven', country_iso_code: 'USA' },
    },
    shop_id: 2001,
    shop_name: 'Pine & Pebble Outfitters',
    order_state: 'RECEIVED',
    created_date: '2026-11-01T10:00:00Z',
    last_updated_date: '2026-11-09T10:00:00Z',
    customer_debited_date: '2026-11-01T10:30:00Z',
    total_price: 159.9,
    currency_iso_code: 'USD',
    has_incident: true,
    has_customer_message: true,
    order_lines: [
      line('ORD-1004-A-1', 'INCIDENT_OPEN', 'PRD-TENT-2P', 3001, 'Two-person trail tent', 1, 159.9, {
        shipped_date: '2026-11-03T10:00:00Z',
        received_date: '2026-11-06T10:00:00Z',
        order_line_state_reason_code: 'DAMAGED',
        order_line_state_reason_label: 'Item arrived damaged',
      }),
    ],
  },
  {
    order_id: 'ORD-1005-B',
    commercial_id: 'ORD-1005',
    customer_notification_email: 'jules.marrow@example.com',
    customer: {
      customer_id: 'C-504',
      firstname: 'Jules',
      lastname: 'Marrow',
      shipping_address: {
        firstname: 'Jules',
        lastname: 'Marrow',
        street_1: '5 Birch Court',
        zip_code: '60601',
        city: 'Elmsford',
        country_iso_code: 'USA',
        country: 'United States',
      },
      billing_address: { firstname: 'Jules', lastname: 'Marrow', city: 'Elmsford', country_iso_code: 'USA' },
    },
    shop_id: 2002,
    shop_name: 'Lumen Home Goods',
    order_state: 'REFUSED',
    order_state_reason_code: 'OUT_OF_STOCK',
    created_date: '2026-10-11T10:00:00Z',
    last_updated_date: '2026-10-12T10:00:00Z',
    total_price: 45,
    currency_iso_code: 'USD',
    has_incident: false,
    order_lines: [
      line('ORD-1005-B-1', 'REFUSED', 'PRD-LAMP-01', 3101, 'Ceramic table lamp', 1, 45, {
        cancelations: [
          {
            id: 'cn-0001',
            amount: 45,
            quantity: 1,
            reason_code: 'OUT_OF_STOCK',
            created_date: '2026-10-12T10:00:00Z',
          },
        ],
      }),
    ],
  },
];

export const SHIPMENTS: readonly Record<string, unknown>[] = [
  {
    id: 'shp-0001',
    order_id: 'ORD-1001-A',
    status: 'SHIPPED',
    status_customer_debit: 'DEBITED',
    created_date: '2026-11-22T11:00:00Z',
    shipped_date: '2026-11-22T12:00:00Z',
    tracking: {
      carrier_code: 'NORTHWIND',
      carrier_name: 'Northwind Parcel',
      tracking_number: 'NW123456789',
      tracking_url: 'https://track.example.com/NW123456789',
    },
    shipment_lines: [
      { order_line_id: 'ORD-1001-A-1', quantity: 1 },
      { order_line_id: 'ORD-1001-A-2', quantity: 1 },
    ],
  },
  {
    id: 'shp-0002',
    order_id: 'ORD-1004-A',
    status: 'RECEIVED',
    status_customer_debit: 'DEBITED',
    created_date: '2026-11-03T09:00:00Z',
    shipped_date: '2026-11-03T10:00:00Z',
    tracking: { carrier_code: 'NORTHWIND' },
    shipment_lines: [{ order_line_id: 'ORD-1004-A-1', quantity: 1 }],
  },
];

export const OFFERS: readonly Record<string, unknown>[] = [
  {
    offer_id: 3001,
    product_sku: 'PRD-TENT-2P',
    shop_sku: 'PP-TENT-2P',
    shop_id: 2001,
    shop_name: 'Pine & Pebble Outfitters',
    active: true,
    state_code: '11',
    price: 159.9,
    applicable_pricing: { price: 159.9 },
    currency_iso_code: 'USD',
    quantity: 12,
    leadtime_to_ship: 2,
    channels: ['WEB', 'APP'],
    description: 'Light two-person tent for trail use.',
  },
  {
    offer_id: 3002,
    product_sku: 'PRD-STAKE-8',
    shop_sku: 'PP-STAKE-8',
    shop_id: 2001,
    shop_name: 'Pine & Pebble Outfitters',
    active: true,
    state_code: '11',
    price: 30,
    currency_iso_code: 'USD',
    quantity: 40,
    leadtime_to_ship: 1,
    channels: ['WEB'],
  },
  {
    offer_id: 3101,
    product_sku: 'PRD-LAMP-01',
    shop_sku: 'LH-LAMP-01',
    shop_id: 2002,
    shop_name: 'Lumen Home Goods',
    active: true,
    state_code: '11',
    price: 45,
    currency_iso_code: 'USD',
    quantity: 5,
    leadtime_to_ship: 3,
    channels: ['WEB'],
  },
  {
    offer_id: 3102,
    product_sku: 'PRD-TENT-2P',
    shop_sku: 'LH-TENT-2P',
    shop_id: 2002,
    shop_name: 'Lumen Home Goods',
    active: false,
    state_code: '11',
    price: 149,
    currency_iso_code: 'USD',
    quantity: 0,
    leadtime_to_ship: 3,
    channels: ['WEB'],
    inactivity_reasons: ['NO_STOCK'],
  },
];

export const HIERARCHIES: readonly Record<string, unknown>[] = [
  { code: 'OUTDOOR', label: 'Outdoor', level: 1 },
  { code: 'OUTDOOR_TENTS', label: 'Tents', level: 2, parent_code: 'OUTDOOR' },
  { code: 'HOME', label: 'Home', level: 1 },
  { code: 'HOME_LIGHTING', label: 'Lighting', level: 2, parent_code: 'HOME' },
];

export const ATTRIBUTES: readonly Record<string, unknown>[] = [
  { code: 'title', label: 'Title', type: 'TEXT', required: true, hierarchy_code: '' },
  { code: 'color', label: 'Colour', type: 'LIST', required: true, values_list: 'colors', hierarchy_code: '' },
  {
    code: 'capacity',
    label: 'Sleeping capacity',
    type: 'INTEGER',
    required: true,
    hierarchy_code: 'OUTDOOR_TENTS',
  },
  {
    code: 'bulb_type',
    label: 'Bulb type',
    type: 'LIST',
    required: false,
    values_list: 'bulbs',
    hierarchy_code: 'HOME_LIGHTING',
  },
];

export const VALUE_LISTS: readonly Record<string, unknown>[] = [
  {
    code: 'colors',
    label: 'Colours',
    values: [
      { code: 'green', label: 'Green' },
      { code: 'sand', label: 'Sand' },
      { code: 'slate', label: 'Slate' },
    ],
  },
  {
    code: 'bulbs',
    label: 'Bulb types',
    values: [
      { code: 'e26', label: 'E26' },
      { code: 'gu10', label: 'GU10' },
    ],
  },
];

export const REASONS: readonly Record<string, unknown>[] = [
  { code: 'OUT_OF_STOCK', label: 'Out of stock', type: 'ORDER_REFUSAL', shop_right: true },
  { code: 'DAMAGED', label: 'Item arrived damaged', type: 'INCIDENT_OPEN', shop_right: false },
  { code: 'CUSTOMER_REQUEST', label: 'Customer request', type: 'REFUND', shop_right: true },
  { code: 'RESOLVED', label: 'Issue resolved with the customer', type: 'INCIDENT_CLOSE', shop_right: true },
];

export const PRODUCT_IMPORTS: readonly Record<string, unknown>[] = [
  {
    import_id: 5001,
    shop_id: 2001,
    import_status: 'COMPLETE',
    date_created: '2026-12-01T09:00:00Z',
    transform_lines_read: 120,
    transform_lines_in_error: 0,
    has_error_report: false,
    has_transformation_error_report: false,
  },
  {
    import_id: 5002,
    shop_id: 2002,
    import_status: 'FAILED',
    date_created: '2026-12-05T14:00:00Z',
    transform_lines_read: 40,
    transform_lines_in_error: 3,
    has_error_report: true,
    has_transformation_error_report: false,
    reason_status: 'Lines in error',
  },
  {
    // The source file itself could not be read: only the transformation report (P47) exists.
    import_id: 5003,
    shop_id: 2001,
    import_status: 'TRANSFORMATION_FAILED',
    date_created: '2026-12-07T10:00:00Z',
    transform_lines_read: 0,
    transform_lines_in_error: 0,
    has_error_report: false,
    has_transformation_error_report: true,
  },
];

export const TRANSFORMATION_ERROR_REPORT: string = [
  'line;error-message',
  '1;The column product-title is missing from the header',
].join('\n');

export const ERROR_REPORT: string = [
  'sku;error-code;error-message',
  'LH-LAMP-02;1000;The attribute color is required',
  'LH-LAMP-03;1001;The value violet is not in the list colors',
  'LH-LAMP-04;1000;The attribute title is required',
].join('\n');

// ---- Phase 6 data ---------------------------------------------------------------------------------------------------

/** Message threads (M10/M11). `shop_id` is the fake's own bookkeeping for seller visibility, not an API field. */
export const THREADS: readonly Record<string, unknown>[] = [
  {
    id: 'a1f0c3e2-0001-4b7a-9c11-000000000001',
    shop_id: 2001,
    topic: { type: 'FREE_TEXT', value: 'Tent arrived with a torn rainfly' },
    entities: [{ type: 'MMP_ORDER', id: 'ORD-1004-A', label: 'ORD-1004-A' }],
    date_created: '2026-11-06T11:00:00Z',
    date_updated: '2026-11-08T09:00:00Z',
    current_participants: [
      { type: 'CUSTOMER', id: 'C-501', display_name: 'Robin Quill' },
      { type: 'SHOP', id: '2001', display_name: 'Pine & Pebble Outfitters' },
    ],
    metadata: {
      last_message_date: '2026-11-08T09:00:00Z',
      last_sender: { type: 'CUSTOMER', display_name: 'Robin Quill' },
      shop_reply_needed_since: '2026-11-08T09:00:00Z',
      total_count: 2,
    },
    messages: [
      {
        id: 'msg-0001',
        date_created: '2026-11-06T11:00:00Z',
        from: { type: 'CUSTOMER', display_name: 'Robin Quill' },
        to: [{ type: 'SHOP', id: '2001', display_name: 'Pine & Pebble Outfitters' }],
        body: 'The rainfly has a tear along the seam. Photo attached.',
        attachments: [{ id: 'att-0001', name: 'rainfly-tear.jpg', size: 482113 }],
      },
      {
        id: 'msg-0002',
        date_created: '2026-11-08T09:00:00Z',
        from: { type: 'CUSTOMER', display_name: 'Robin Quill' },
        to: [{ type: 'SHOP', id: '2001', display_name: 'Pine & Pebble Outfitters' }],
        body: 'Any news on a replacement?',
        attachments: [],
      },
    ],
  },
  {
    id: 'a1f0c3e2-0002-4b7a-9c11-000000000002',
    shop_id: 2002,
    topic: { type: 'FREE_TEXT', value: 'Is the lamp shade included?' },
    entities: [{ type: 'MMP_OFFER', id: '3101', label: 'Ceramic table lamp' }],
    date_created: '2026-12-01T15:00:00Z',
    date_updated: '2026-12-01T17:00:00Z',
    current_participants: [
      { type: 'CUSTOMER', id: 'C-503', display_name: 'Ada Pennywhistle' },
      { type: 'SHOP', id: '2002', display_name: 'Lumen Home Goods' },
    ],
    metadata: {
      last_message_date: '2026-12-01T17:00:00Z',
      last_sender: { type: 'SHOP', display_name: 'Lumen Home Goods' },
      total_count: 2,
    },
    messages: [
      {
        id: 'msg-0003',
        date_created: '2026-12-01T15:00:00Z',
        from: { type: 'CUSTOMER', display_name: 'Ada Pennywhistle' },
        to: [{ type: 'SHOP', id: '2002', display_name: 'Lumen Home Goods' }],
        body: 'Does the lamp come with its shade?',
        attachments: [],
      },
      {
        id: 'msg-0004',
        date_created: '2026-12-01T17:00:00Z',
        from: { type: 'SHOP', display_name: 'Lumen Home Goods' },
        to: [{ type: 'CUSTOMER', id: 'C-503', display_name: 'Ada Pennywhistle' }],
        body: 'Yes, a linen shade is included.',
        attachments: [],
      },
    ],
  },
  {
    id: 'a1f0c3e2-0003-4b7a-9c11-000000000003',
    shop_id: 2002,
    topic: { type: 'FREE_TEXT', value: 'Missing company registration document' },
    entities: [{ type: 'SELLER_OPERATOR', id: '2002', label: 'Lumen Home Goods' }],
    date_created: '2026-12-03T08:00:00Z',
    date_updated: '2026-12-03T08:00:00Z',
    current_participants: [
      { type: 'OPERATOR', display_name: 'Harbor Lane Market' },
      { type: 'SHOP', id: '2002', display_name: 'Lumen Home Goods' },
    ],
    metadata: {
      last_message_date: '2026-12-03T08:00:00Z',
      last_sender: { type: 'OPERATOR', display_name: 'Harbor Lane Market' },
      shop_reply_needed_since: '2026-12-03T08:00:00Z',
      total_count: 1,
    },
    messages: [
      {
        id: 'msg-0005',
        date_created: '2026-12-03T08:00:00Z',
        from: { type: 'OPERATOR', display_name: 'Harbor Lane Market' },
        to: [{ type: 'SHOP', id: '2002', display_name: 'Lumen Home Goods' }],
        body: 'Please upload your company registration document.',
        attachments: [],
      },
    ],
  },
];

/** Order documents (OR72): metadata only. */
export const ORDER_DOCUMENTS: readonly Record<string, unknown>[] = [
  {
    id: 9001,
    order_id: 'ORD-1001-A',
    type: 'CUSTOMER_INVOICE',
    file_name: 'invoice-ORD-1001-A.pdf',
    file_size: 48211,
    date_uploaded: '2026-11-22T12:30:00Z',
  },
  {
    id: 9002,
    order_id: 'ORD-1001-A',
    type: 'SHIPPING_LABEL',
    file_name: 'label-ORD-1001-A.pdf',
    file_size: 20110,
    date_uploaded: '2026-11-22T11:30:00Z',
  },
  {
    id: 9003,
    order_id: 'ORD-1002-A',
    type: 'SHIPPING_LABEL',
    file_name: 'label-ORD-1002-A.pdf',
    file_size: 19876,
    date_uploaded: '2026-11-25T09:00:00Z',
  },
];

/** Document types (DO01). */
export const DOCUMENT_TYPES: readonly Record<string, unknown>[] = [
  { code: 'CUSTOMER_INVOICE', label: 'Customer invoice', entities: ['ORDER'] },
  { code: 'SHIPPING_LABEL', label: 'Shipping label', entities: ['ORDER'] },
  { code: 'COMPANY_REGISTRATION', label: 'Company registration', entities: ['SHOP'] },
  { code: 'ID_DOCUMENT', label: 'Identity document', entities: ['SHOP'] },
];

/** Custom field definitions (AF01). */
export const ADDITIONAL_FIELDS: readonly Record<string, unknown>[] = [
  { code: 'gift_wrap', label: 'Gift wrap', type: 'BOOLEAN', entity: 'ORDER', required: false },
  { code: 'delivery_note', label: 'Delivery note', type: 'STRING', entity: 'ORDER', required: false },
  { code: 'engraving', label: 'Engraving text', type: 'STRING', entity: 'ORDER_LINE', required: false },
];

/** Returns (RT11). `shop_id` is the fake's bookkeeping. */
export const RETURNS: readonly Record<string, unknown>[] = [
  {
    id: 'ret-0001',
    shop_id: 2001,
    rma: 'RMA-1001',
    state: 'WAITING_ACCEPTANCE',
    order_id: 'ORD-1001-A',
    order_commercial_id: 'ORD-1001',
    reason_code: 'CUSTOMER_REQUEST',
    description: 'Ordered too many stakes',
    date_created: '2026-11-25T10:00:00Z',
    last_updated: '2026-11-25T10:00:00Z',
    return_lines: [{ order_line_id: 'ORD-1001-A-2', quantity: 1 }],
  },
  {
    id: 'ret-0002',
    shop_id: 2002,
    rma: 'RMA-1005',
    state: 'CLOSED',
    order_id: 'ORD-1005-B',
    order_commercial_id: 'ORD-1005',
    reason_code: 'DAMAGED',
    date_created: '2026-10-15T10:00:00Z',
    last_updated: '2026-10-20T10:00:00Z',
    return_lines: [{ order_line_id: 'ORD-1005-B-1', quantity: 1 }],
    tracking: { carrier_code: 'NORTHWIND', carrier_name: 'Northwind Parcel', tracking_number: 'NWR555' },
  },
];

/** Offer imports (OF02/OF04). */
export const OFFER_IMPORTS: readonly Record<string, unknown>[] = [
  {
    import_id: 6001,
    shop_id: 2001,
    status: 'COMPLETE',
    mode: 'NORMAL',
    origin: 'API',
    date_created: '2026-12-02T09:00:00Z',
    lines_read: 3,
    lines_in_success: 3,
    lines_in_error: 0,
    lines_in_pending: 0,
    offer_inserted: 1,
    offer_updated: 2,
    offer_deleted: 0,
    has_error_report: false,
  },
  {
    import_id: 6002,
    shop_id: 2002,
    status: 'COMPLETE',
    mode: 'NORMAL',
    origin: 'FTP',
    date_created: '2026-12-06T09:00:00Z',
    lines_read: 4,
    lines_in_success: 2,
    lines_in_error: 2,
    lines_in_pending: 0,
    offer_inserted: 0,
    offer_updated: 2,
    offer_deleted: 0,
    has_error_report: true,
    reason_status: 'Some lines were rejected',
  },
];

export const OFFER_ERROR_REPORT: string = [
  'sku;product-id;error-message',
  'LH-LAMP-02;PRD-LAMP-02;The product does not exist',
  'LH-SHADE-01;PRD-SHADE-01;The price must be greater than zero',
].join('\n');

/** Price imports (PRI02): import ids are strings. */
export const PRICE_IMPORTS: readonly Record<string, unknown>[] = [
  {
    import_id: 'pri-7001',
    shop_id: 2001,
    status: 'COMPLETE',
    origin: 'API',
    date_created: '2026-12-08T09:00:00Z',
    lines_in_success: 2,
    lines_in_error: 0,
    offers_updated: 2,
    offers_in_error: 0,
    has_error_report: false,
  },
  {
    import_id: 'pri-7002',
    shop_id: 2002,
    status: 'FAILED',
    origin: 'API',
    date_created: '2026-12-09T09:00:00Z',
    lines_in_success: 0,
    lines_in_error: 1,
    offers_updated: 0,
    offers_in_error: 1,
    has_error_report: true,
    reason_status: 'All lines were rejected',
  },
];

export const PRICE_ERROR_REPORT: string = [
  'offer-sku;price;error-message',
  'LH-LAMP-01;-5;The price must be greater than zero',
].join('\n');

/** Stock imports (STO02): one status per id, no list. */
export const STOCK_IMPORTS: readonly Record<string, unknown>[] = [
  {
    import_id: 'sto-8001',
    shop_id: 2002,
    status: 'COMPLETE',
    date_created: '2026-12-10T09:00:00Z',
    lines_in_success: 1,
    lines_in_error: 1,
    has_error_report: true,
  },
];

export const STOCK_ERROR_REPORT: string = [
  'offer-sku;quantity;error-message',
  'LH-TENT-2P;-1;The quantity must be zero or more',
].join('\n');

/** Offers changed since a date, as the OF51 CSV export (semicolon-separated). */
export const OFFERS_EXPORT_HEADER =
  'offer-id;product-sku;shop-sku;shop-id;shop-name;price;quantity;active;last-updated';
export const OFFERS_EXPORT_ROWS: readonly { readonly updated: string; readonly line: string }[] = [
  {
    updated: '2026-12-02T09:00:00Z',
    line: '3001;PRD-TENT-2P;PP-TENT-2P;2001;Pine & Pebble Outfitters;159.90;12;true;2026-12-02T09:00:00Z',
  },
  {
    updated: '2026-12-02T09:00:00Z',
    line: '3002;PRD-STAKE-8;PP-STAKE-8;2001;Pine & Pebble Outfitters;30.00;40;true;2026-12-02T09:00:00Z',
  },
  {
    updated: '2026-12-06T09:00:00Z',
    line: '3101;PRD-LAMP-01;LH-LAMP-01;2002;Lumen Home Goods;45.00;5;true;2026-12-06T09:00:00Z',
  },
  {
    updated: '2026-12-10T09:00:00Z',
    line: '3102;PRD-TENT-2P;LH-TENT-2P;2002;Lumen Home Goods;149.00;0;false;2026-12-10T09:00:00Z',
  },
];

/** Shop documents (S30): metadata only. Quiet Fern Studio has none. */
export const SHOP_DOCUMENTS: readonly Record<string, unknown>[] = [
  {
    id: 9501,
    shop_id: 2001,
    type: 'COMPANY_REGISTRATION',
    file_name: 'registration.pdf',
    date_uploaded: '2025-03-14T10:00:00Z',
  },
  {
    id: 9502,
    shop_id: 2001,
    type: 'ID_DOCUMENT',
    file_name: 'id.pdf',
    date_uploaded: '2025-03-14T10:05:00Z',
  },
  {
    id: 9503,
    shop_id: 2002,
    type: 'ID_DOCUMENT',
    file_name: 'id-scan.pdf',
    date_uploaded: '2025-06-02T10:00:00Z',
  },
];

/** Accounting documents (IV01). */
export const INVOICES: readonly Record<string, unknown>[] = [
  {
    invoice_id: 11001,
    type: 'AUTO_INVOICE',
    state: 'COMPLETE',
    shop_id: 2001,
    shop_name: 'Pine & Pebble Outfitters',
    date_created: '2026-11-30T23:00:00Z',
    issue_date: '2026-11-30T23:00:00Z',
    due_date: '2026-12-15T00:00:00Z',
    currency_iso_code: 'USD',
    total_amount_excl_taxes: 41.5,
    total_amount_incl_taxes: 49.8,
    payment: { state: 'PAID', transaction_date: '2026-12-02T10:00:00Z' },
    issuing_user: { type: 'BATCH', information: 'Automatic action' },
  },
  {
    invoice_id: 11002,
    type: 'AUTO_INVOICE',
    state: 'COMPLETE',
    shop_id: 2002,
    shop_name: 'Lumen Home Goods',
    date_created: '2026-11-30T23:00:00Z',
    issue_date: '2026-11-30T23:00:00Z',
    due_date: '2026-12-15T00:00:00Z',
    currency_iso_code: 'USD',
    total_amount_excl_taxes: 12.75,
    total_amount_incl_taxes: 15.3,
    payment: { state: 'PENDING' },
    issuing_user: { type: 'BATCH', information: 'Automatic action' },
  },
  {
    invoice_id: 11003,
    type: 'MANUAL_CREDIT',
    state: 'COMPLETE',
    shop_id: 2001,
    shop_name: 'Pine & Pebble Outfitters',
    date_created: '2026-12-05T10:00:00Z',
    issue_date: '2026-12-05T10:00:00Z',
    currency_iso_code: 'USD',
    total_amount_excl_taxes: 5,
    total_amount_incl_taxes: 6,
    payment: { state: 'PENDING' },
    issuing_user: { type: 'OPERATOR', information: 'Harbor Lane finance' },
  },
];
