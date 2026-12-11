// SPDX-License-Identifier: Apache-2.0
// Tool behaviour over the fake marketplace: answers, roles, paging, costs and the error paths agents meet.
import { describe, expect, it } from 'vitest';
import { CORE_TOOLS, checkOrder, type ToolContext } from '../src/index.ts';
import { FakeMirakl, ORDERS, operatorConnection, sellerConnection, testContext } from './harness/index.ts';
import { connect } from './helpers.ts';

function costOf(name: string): number {
  const t = CORE_TOOLS.find((x) => x.name === name);
  if (t === undefined) throw new Error(name);
  return t.cost;
}

/** Upstream requests a call made must stay within the tool's declared cost (no retries in these tests). */
function expectWithinCost(fake: FakeMirakl, name: string): void {
  expect(fake.apiRequests.length, name).toBeLessThanOrEqual(costOf(name));
}

describe('whoami', () => {
  it('describes the connection without secrets and checks it', async () => {
    const t = await connect();
    const r = await t.call('whoami');
    expect(r.isError).toBe(false);
    expect(r.text).toContain('connection "default" (operator, bearer)');
    expect(r.text).toContain('connection check ok');
    expect(r.text).not.toContain('op-key-7f3c9a1e5b2d4c6f8a0b');
    expect(r.structured?.['connections']).toHaveLength(2);
    expectWithinCost(t.fake, 'whoami');
  });

  it('reads the shop of a seller credential', async () => {
    const t = await connect();
    const r = await t.call('whoami', { connection: 'seller' });
    expect(r.structured?.['check']).toMatchObject({ status: 'ok', shopId: '2001' });
  });

  it('reports a refused credential as a failed check with a hint', async () => {
    const t = await connect(new FakeMirakl({ status: 401 }));
    const r = await t.call('whoami');
    expect(r.isError).toBe(false);
    expect(r.structured?.['check']).toMatchObject({ status: 'failed', code: 'MB_UPSTREAM_AUTH' });
  });
});

describe('orders', () => {
  it('searches orders by state with an offset cursor', async () => {
    const t = await connect();
    const first = await t.call('search_orders', { limit: 2 });
    expect(first.structured?.['items']).toHaveLength(2);
    expect(first.structured?.['totalCount']).toBe(ORDERS.length);
    const cursor = first.structured?.['nextCursor'] as string;
    expect(cursor).toBeTypeOf('string');
    const second = await t.call('search_orders', { limit: 2, cursor });
    expect((second.structured?.['items'] as Array<{ order_id: string }> | undefined)?.[0]?.order_id).toBe(
      'ORD-1002-A',
    );
    expect(t.fake.apiRequests.at(-1)?.query.get('offset')).toBe('2');
    // A cursor from another question is refused.
    const other = await t.call('search_orders', { states: ['SHIPPING'], cursor });
    expect(other.isError).toBe(true);
    expect(other.text).toContain('MB_CURSOR_INVALID');
  });

  it('sends the filters Mirakl expects', async () => {
    const t = await connect();
    await t.call('search_orders', { states: ['SHIPPING', 'SHIPPED'], shop_ids: [2001], has_incident: false });
    const q = t.fake.apiRequests[0]?.query;
    expect(q?.get('order_state_codes')).toBe('SHIPPING,SHIPPED');
    expect(q?.get('shop_ids')).toBe('2001');
    expect(q?.get('has_incident')).toBe('false');
    expect(q?.get('max')).toBe('20');
  });

  it('refuses operator-only filters for a seller credential before calling Mirakl', async () => {
    const t = await connect();
    const r = await t.call('search_orders', { connection: 'seller', commercial_ids: ['ORD-1001'] });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('MB_ROLE_UNSUPPORTED');
    expect(t.fake.apiRequests).toHaveLength(0);
  });

  it('a seller only sees its own shop', async () => {
    const t = await connect();
    const r = await t.call('search_orders', { connection: 'seller' });
    const items = r.structured?.['items'] as Array<{ shop_id: number }>;
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((o) => o.shop_id === 2001)).toBe(true);
  });

  it('gets every seller order of a commercial id with lines and shipments', async () => {
    const t = await connect();
    const r = await t.call('get_order', { commercial_id: 'ORD-1001' });
    expect(r.isError).toBe(false);
    expect(r.structured?.['orders']).toHaveLength(2);
    expect(r.structured?.['lines']).toHaveLength(3);
    expect(r.structured?.['shipments']).toHaveLength(1);
    expect(r.text).toContain('split into 2 seller orders');
    expectWithinCost(t.fake, 'get_order');
  });

  it('needs exactly one of order_id and commercial_id', async () => {
    const t = await connect();
    const r = await t.call('get_order', {});
    expect(r.isError).toBe(true);
    expect(r.text).toContain('exactly one of order_id and commercial_id');
  });

  it('explains an unknown order id', async () => {
    const t = await connect();
    const r = await t.call('get_order', { order_id: 'ORD-9999-A' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('MB_NOT_FOUND');
    expect(r.text).toContain('commercial id');
  });

  it('carries on when the shipments API is not there', async () => {
    const t = await connect(new FakeMirakl({ missing: ['/shipments'] }));
    const r = await t.call('get_order', { order_id: 'ORD-1001-A' });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('Shipments could not be read');
  });

  it('lists shipments with a seek cursor', async () => {
    const t = await connect();
    const first = await t.call('list_shipments', { limit: 1 });
    expect(first.structured?.['items']).toHaveLength(1);
    const second = await t.call('list_shipments', { limit: 1, cursor: first.structured?.['nextCursor'] });
    expect(t.fake.apiRequests.at(-1)?.query.get('page_token')).toBe('t1');
    expect(
      (second.structured?.['items'] as Array<{ shipment_id: string }> | undefined)?.[0]?.shipment_id,
    ).toBe('shp-0002');
  });
});

describe('diagnose_order', () => {
  it('finds the waiting debit and the shipped order of one purchase', async () => {
    const t = await connect();
    const r = await t.call('diagnose_order', { commercial_id: 'ORD-1001' });
    expect(r.isError).toBe(false);
    const checks = r.structured?.['checks'] as Array<{ order_id: string; check: string; status: string }>;
    expect(checks.find((c) => c.order_id === 'ORD-1001-B' && c.check === 'payment')?.status).toBe(
      'attention',
    );
    expect(checks.find((c) => c.order_id === 'ORD-1001-A' && c.check === 'shipments')?.status).toBe('pass');
    expectWithinCost(t.fake, 'diagnose_order');
  });

  it('flags incidents, refusals, missed deadlines and missing tracking', () => {
    const now = Date.parse('2026-12-11T00:00:00Z');
    const byId = (id: string) => ORDERS.find((o) => o['order_id'] === id);
    const status = (id: string, check: string, shipments = []) =>
      checkOrder(byId(id), shipments, now).find((c) => c.check === check)?.status;
    expect(status('ORD-1004-A', 'incidents')).toBe('fail');
    expect(status('ORD-1005-B', 'acceptance')).toBe('fail');
    expect(status('ORD-1002-A', 'shipping deadline')).toBe('fail');
    expect(status('ORD-1003-A', 'acceptance')).toBe('attention');
    expect(
      checkOrder(
        byId('ORD-1004-A'),
        [
          {
            shipment_id: 's',
            order_id: 'ORD-1004-A',
            state: 'RECEIVED',
            debit_state: undefined,
            created: undefined,
            shipped: undefined,
            carrier: undefined,
            tracking_number: undefined,
            lines: 1,
            quantity: 1,
          },
        ],
        now,
      ).find((c) => c.check === 'shipments')?.status,
    ).toBe('attention');
    // Unknown, never a guess, when shipments could not be read.
    expect(checkOrder(byId('ORD-1001-A'), undefined, now).find((c) => c.check === 'shipments')?.status).toBe(
      'unknown',
    );
  });
});

describe('shops, offers and catalog', () => {
  it('lists shops for an operator and refuses a seller', async () => {
    const t = await connect();
    const r = await t.call('list_shops', {});
    expect(r.structured?.['items']).toHaveLength(3);
    const s = await t.call('list_shops', { connection: 'seller' });
    expect(s.isError).toBe(true);
    expect(s.text).toContain('MB_ROLE_UNSUPPORTED');
  });

  it('shows inactive offers with reasons on request', async () => {
    const t = await connect();
    const active = await t.call('get_product_offers', { product_skus: ['PRD-TENT-2P', 'PRD-NOPE'] });
    expect(active.structured?.['items']).toHaveLength(1);
    expect(active.text).toContain('1 SKU(s) were not returned');
    const all = await t.call('get_product_offers', { product_skus: ['PRD-TENT-2P'], all_offers: true });
    const rows = all.structured?.['items'] as Array<{ offer_id: number; inactivity_reasons?: string }>;
    expect(rows.find((o) => o.offer_id === 3102)?.inactivity_reasons).toBe('NO_STOCK');
    expect(t.fake.apiRequests[0]?.query.get('product_ids')).toBe('PRD-TENT-2P,PRD-NOPE');
  });

  it('gets one offer', async () => {
    const t = await connect();
    const r = await t.call('get_offer', { offer_id: 3001 });
    expect(r.text).toContain('Offer 3001');
    expect(t.fake.apiRequests[0]?.path).toBe('/offers/3001');
    const missing = await t.call('get_offer', { offer_id: 9 });
    expect(missing.text).toContain('MB_NOT_FOUND');
  });

  it('reads the catalog model', async () => {
    const t = await connect();
    const h = await t.call('list_hierarchies', { contains: 'tent' });
    expect(h.structured?.['items']).toEqual([
      { code: 'OUTDOOR_TENTS', label: 'Tents', level: 2, parent_code: 'OUTDOOR' },
    ]);
    const a = await t.call('list_product_attributes', { hierarchy: 'OUTDOOR_TENTS' });
    expect(a.structured?.['items']).toHaveLength(3);
    const v = await t.call('list_value_lists', { code: 'colors' });
    expect(v.structured?.['items']).toHaveLength(3);
    const lists = await t.call('list_value_lists', {});
    expect(lists.structured?.['items']).toEqual([
      { code: 'colors', label: 'Colours', values: 3 },
      { code: 'bulbs', label: 'Bulb types', values: 2 },
    ]);
  });

  it('caches reference data per connection', async () => {
    const fake = new FakeMirakl();
    const ctx = testContext({ fetch: fake.fetch });
    const tool = CORE_TOOLS.find((x) => x.name === 'list_reference_data');
    const run = (c: ToolContext) =>
      tool?.handler(tool.inputSchema.parse({ kind: 'reasons' }), c) as Promise<{ text: string }>;
    await run(ctx);
    const again = await run({ ...ctx, budget: ctx.budget });
    expect(again.text).toContain('(cached)');
    expect(fake.apiRequests).toHaveLength(1);
  });
});

describe('imports', () => {
  it('lists product imports and filters by status', async () => {
    const t = await connect();
    const r = await t.call('list_product_imports', { status: 'FAILED' });
    expect(r.structured?.['items']).toHaveLength(1);
    expect(t.fake.apiRequests[0]?.query.get('status')).toBe('FAILED');
  });

  it('returns the status and the first lines of the error report', async () => {
    const t = await connect();
    const r = await t.call('get_import_status', { kind: 'products', import_id: 5002 });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('FAILED');
    expect(r.text).toContain('The attribute color is required');
    expect(r.structured?.['errorReport']).toEqual({ lines: 4, shown: 4 });
    expect(t.fake.apiRequests.map((x) => x.path)).toEqual([
      '/products/imports/5002',
      '/products/imports/5002/error_report',
    ]);
  });

  it('reads the transformation report when only the source file failed', async () => {
    const t = await connect();
    const r = await t.call('get_import_status', { kind: 'products', import_id: 5003 });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('product-title is missing');
    expect(t.fake.apiRequests.map((x) => x.path)).toEqual([
      '/products/imports/5003',
      '/products/imports/5003/transformation_error_report',
    ]);
  });

  it('asks for no report when the status says there is none', async () => {
    const t = await connect();
    const r = await t.call('get_import_status', { kind: 'products', import_id: 5001 });
    expect(r.isError).toBe(false);
    expect(t.fake.apiRequests.map((x) => x.path)).toEqual(['/products/imports/5001']);
  });

  it('refuses operator import kinds for a seller', async () => {
    const t = await connect();
    const r = await t.call('get_import_status', { connection: 'seller', kind: 'hierarchies', import_id: 1 });
    expect(r.text).toContain('MB_ROLE_UNSUPPORTED');
  });
});

describe('connections', () => {
  it('refuses an unknown connection with the known names', async () => {
    const t = await connect();
    const r = await t.call('search_orders', { connection: 'nope' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('MB_CONNECTION_UNKNOWN');
    expect(r.text).toContain('default, seller');
  });

  it('uses each connection credential as Mirakl expects', async () => {
    const t = await connect();
    await t.call('search_orders', {});
    await t.call('search_orders', { connection: 'seller' });
    expect(t.fake.apiRequests[0]?.headers['authorization']).toMatch(/^Bearer /);
    expect(t.fake.apiRequests[1]?.headers['authorization']).not.toMatch(/^Bearer /);
  });

  it('keeps operator and seller connections apart in the helpers', () => {
    expect(operatorConnection().role).toBe('operator');
    expect(sellerConnection().role).toBe('seller');
  });
});

describe('customer data (opt-in)', () => {
  const PERSONAL = ['Robin', 'Quill', 'robin.quill@example.com', 'Lantern Row', '555 0101'];

  it('is hidden by default in every order tool', async () => {
    const t = await connect();
    for (const [tool, args] of [
      ['get_order', { commercial_id: 'ORD-1001' }],
      ['search_orders', {}],
      ['diagnose_order', { commercial_id: 'ORD-1001' }],
    ] as const) {
      const r = await t.call(tool, args);
      const all = r.text + JSON.stringify(r.structured);
      for (const p of PERSONAL) expect(all, `${tool}: ${p}`).not.toContain(p);
    }
    const r = await t.call('get_order', { order_id: 'ORD-1001-A' });
    expect(r.structured?.['customerData']).toBe('hidden');
  });

  it('is shown, inside the envelope, when the connection turns it on', async () => {
    const t = await connect(new FakeMirakl(), [{ ...operatorConnection(), customerData: true }]);
    const r = await t.call('get_order', { order_id: 'ORD-1001-A' });
    expect(r.structured?.['customerData']).toBe('shown');
    expect(r.structured?.['customers']).toEqual([
      expect.objectContaining({
        order_id: 'ORD-1001-A',
        customer_id: 'C-501',
        name: 'Robin Quill',
        email: 'robin.quill@example.com',
        shipping_city: 'Brookhaven',
      }),
    ]);
    // Personal data is upstream data: never in the summary or notes.
    const outside = r.text.replace(
      /<untrusted-data id="([0-9a-f]{16})"[^>]*>[\s\S]*?<\/untrusted-data id="\1">/g,
      '',
    );
    expect(outside).not.toContain('Robin');
    const s = await t.call('search_orders', { order_ids: ['ORD-1001-A'] });
    expect(s.structured?.['items']).toEqual([
      expect.objectContaining({ customer_id: 'C-501', customer_name: 'Robin Quill' }),
    ]);
  });

  it('whoami says whether customer data is shown', async () => {
    const t = await connect(new FakeMirakl(), [{ ...operatorConnection(), customerData: true }]);
    const r = await t.call('whoami', { probe: false });
    expect(r.structured?.['connection']).toMatchObject({ customerData: 'shown' });
  });
});
