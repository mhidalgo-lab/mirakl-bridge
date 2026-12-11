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
}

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
    order_lines: [
      line('ORD-1001-A-1', 'SHIPPED', 'PRD-TENT-2P', 3001, 'Two-person trail tent', 1, 159.9, {
        shipped_date: '2026-11-22T12:00:00Z',
      }),
      line('ORD-1001-A-2', 'SHIPPED', 'PRD-STAKE-8', 3002, 'Aluminium tent stakes (8)', 1, 30, {
        shipped_date: '2026-11-22T12:00:00Z',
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
    order_lines: [
      line('ORD-1004-A-1', 'INCIDENT_OPEN', 'PRD-TENT-2P', 3001, 'Two-person trail tent', 1, 159.9, {
        shipped_date: '2026-11-03T10:00:00Z',
        received_date: '2026-11-06T10:00:00Z',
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
    order_lines: [line('ORD-1005-B-1', 'REFUSED', 'PRD-LAMP-01', 3101, 'Ceramic table lamp', 1, 45)],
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
