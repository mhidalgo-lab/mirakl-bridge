// SPDX-License-Identifier: Apache-2.0
// Composite reports: orders at risk (P6-12) and what changed (P6-14).
import { describe, expect, it } from 'vitest';
import { CORE_TOOLS } from '../src/index.ts';
import { FakeMirakl } from './harness/index.ts';
import { type CallResult, connect } from './helpers.ts';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const items = (r: CallResult) => r.structured?.['items'] as Array<Record<string, unknown>>;
const coverage = (r: CallResult) => r.structured?.['coverage'] as Array<Record<string, unknown>>;
const status = (r: CallResult, part: string) => coverage(r).find((c) => c['part'] === part)?.['status'];
const tool = (name: string) => CORE_TOOLS.find((t) => t.name === name);
const only = (...names: string[]) => CORE_TOOLS.filter((t) => names.includes(t.name));

describe('report_orders_at_risk', () => {
  it('reports late shipping, long acceptance, long debit and open incidents with who must act', async () => {
    const t = await connect(new FakeMirakl(), undefined, { now: NOW });
    const r = await t.call('report_orders_at_risk');
    expect(r.isError, r.text).toBe(false);
    const rows = items(r);
    const by = (id: string) => rows.find((x) => x['order_id'] === id);
    expect(by('ORD-1002-A')).toMatchObject({ reason: 'LATE_SHIPPING', who_must_act: 'SHOP', shop_id: 2001 });
    expect(by('ORD-1003-A')).toMatchObject({ reason: 'WAITING_ACCEPTANCE_LONG', who_must_act: 'SHOP' });
    expect(by('ORD-1001-B')).toMatchObject({ reason: 'DEBIT_PENDING_LONG', who_must_act: 'OPERATOR' });
    expect(by('ORD-1004-A')).toMatchObject({ reason: 'INCIDENT_OPEN' });
    expect(rows[0]?.['reason']).toBe('LATE_SHIPPING');
    expect(coverage(r).map((c) => c['status'])).toEqual(['read', 'read', 'read', 'read']);
    expect(r.structured?.['byShop']).toBeDefined();
    expect(t.fake.apiRequests.length).toBeLessThanOrEqual(tool('report_orders_at_risk')?.cost ?? 0);
    // Summary carries counts and codes only.
    expect(r.text.split('\n')[0]).toMatch(/LATE_SHIPPING 1.*INCIDENT_OPEN 1/);
  });

  it('sends the thresholds to Mirakl as filters', async () => {
    const t = await connect(new FakeMirakl(), undefined, { now: NOW });
    await t.call('report_orders_at_risk', { shop_ids: [2002] });
    const acceptance = t.fake.apiRequests.find(
      (x) => x.query.get('order_state_codes') === 'WAITING_ACCEPTANCE',
    );
    expect(acceptance?.query.get('end_date')).toBe('2026-12-12T12:00:00.000Z');
    expect(acceptance?.query.get('shop_ids')).toBe('2002');
  });

  it('marks due soon within 24 hours', async () => {
    const t = await connect(new FakeMirakl(), undefined, { now: Date.parse('2026-11-26T12:00:00Z') });
    const r = await t.call('report_orders_at_risk');
    expect(items(r).find((x) => x['order_id'] === 'ORD-1002-A')).toMatchObject({
      reason: 'DUE_SOON',
      hours: 20,
    });
  });

  describe('with more SHIPPING orders than one page', () => {
    /** `n` SHIPPING orders, oldest first as Mirakl lists them: all late, but the newest, due in 10 hours. */
    const backlog = (n: number, options: { failTail?: boolean } = {}) => {
      const orders = Array.from({ length: n }, (_, i) => ({
        order_id: `ORD-9${String(i).padStart(4, '0')}-A`,
        shop_id: 2001,
        order_state: 'SHIPPING',
        created_date: '2026-10-01T00:00:00Z',
        shipping_deadline: new Date(NOW + (i === n - 1 ? 10 : -48) * 3_600_000).toISOString(),
      }));
      const fake = new FakeMirakl();
      const offsets: number[] = [];
      const fetch = (async (input: string, init?: RequestInit) => {
        const url = new URL(input);
        if (url.searchParams.get('order_state_codes') !== 'SHIPPING') return fake.fetch(input, init);
        const offset = Number(url.searchParams.get('offset'));
        offsets.push(offset);
        const failed = options.failTail === true && offset > 0;
        return new Response(
          JSON.stringify(
            failed ? { status: 403 } : { orders: orders.slice(offset, offset + 100), total_count: n },
          ),
          { status: failed ? 403 : 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fake.fetch;
      return { fake, fetch, offsets };
    };
    const count = (r: CallResult, reason: string) =>
      ((r.structured?.['counts'] ?? []) as Array<Record<string, unknown>>).find(
        (c) => c['reason'] === reason,
      );

    it('finds an order due soon behind a backlog of late ones', async () => {
      const b = backlog(350);
      const t = await connect(b.fake, undefined, { now: NOW, fetch: b.fetch });
      const r = await t.call('report_orders_at_risk', { limit: 1 });
      expect(r.isError, r.text).toBe(false);
      expect(b.offsets).toEqual([0, 250]);
      expect(count(r, 'DUE_SOON')).toMatchObject({ orders: 1, exact: false });
      expect(count(r, 'LATE_SHIPPING')).toMatchObject({ orders: 199, exact: false });
      expect(status(r, 'shipping deadlines')).toBe('partial');
      expect(r.text).toContain('DUE_SOON at least 1');
      expect(r.text).toContain('does not mean that none is');
    });

    it('reads up to two pages in full, each order once', async () => {
      const b = backlog(150);
      const t = await connect(b.fake, undefined, { now: NOW, fetch: b.fetch });
      const r = await t.call('report_orders_at_risk');
      expect(b.offsets).toEqual([0, 100]);
      expect(count(r, 'DUE_SOON')).toMatchObject({ orders: 1, exact: true });
      expect(count(r, 'LATE_SHIPPING')).toMatchObject({ orders: 149, exact: true });
      expect(status(r, 'shipping deadlines')).toBe('read');
    });

    it('keeps the first page and says so when the newest cannot be read', async () => {
      const refused = backlog(350, { failTail: true });
      const a = await connect(refused.fake, undefined, { now: NOW, fetch: refused.fetch });
      const spent = backlog(350);
      const c = await connect(spent.fake, undefined, {
        now: NOW,
        fetch: spent.fetch,
        limits: { callBudget: 4 },
      });
      for (const t of [a, c]) {
        const r = await t.call('report_orders_at_risk');
        expect(r.isError, r.text).toBe(false);
        expect(count(r, 'LATE_SHIPPING')).toMatchObject({ orders: 100, exact: false });
        expect(r.text).toContain('the newest were not read');
      }
    });
  });

  it('pages detail with a cursor bound to the question', async () => {
    const t = await connect(new FakeMirakl(), undefined, { now: NOW });
    const first = await t.call('report_orders_at_risk', { limit: 2 });
    expect(items(first)).toHaveLength(2);
    const cursor = first.structured?.['nextCursor'] as string;
    expect(cursor).toBeTruthy();
    const second = await t.call('report_orders_at_risk', { limit: 2, cursor });
    expect(items(second)).toHaveLength(2);
    expect(items(second)[0]).not.toEqual(items(first)[0]);
    const other = await t.call('report_orders_at_risk', { limit: 2, cursor, shop_ids: [2001] });
    expect(other.isError).toBe(true);
    expect(other.text).toContain('MB_CURSOR_INVALID');
  });

  it('works for a seller and refuses operator-only arguments', async () => {
    const t = await connect(new FakeMirakl(), undefined, { now: NOW });
    const r = await t.call('report_orders_at_risk', { connection: 'seller' });
    expect(r.isError, r.text).toBe(false);
    expect(items(r).every((x) => x['shop_id'] === 2001)).toBe(true);
    const bad = await t.call('report_orders_at_risk', { connection: 'seller', shop_ids: [2001] });
    expect(bad.isError).toBe(true);
    expect(t.fake.apiRequests.length).toBe(4);
  });

  it('says not granted when the caller does not hold search_orders', async () => {
    const t = await connect(new FakeMirakl(), undefined, {
      now: NOW,
      tools: only('report_orders_at_risk'),
    });
    const r = await t.call('report_orders_at_risk');
    expect(r.isError, r.text).toBe(false);
    expect(coverage(r).every((c) => c['status'] === 'not granted')).toBe(true);
    expect(t.fake.apiRequests).toHaveLength(0);
  });

  it('says unavailable when Mirakl refuses, and skipped (budget) when the budget is spent', async () => {
    const down = await connect(new FakeMirakl({ missing: ['/orders'] }), undefined, { now: NOW });
    const r = await down.call('report_orders_at_risk');
    expect(r.isError, r.text).toBe(false);
    expect(coverage(r).every((c) => c['status'] === 'unavailable')).toBe(true);
    const tight = await connect(new FakeMirakl(), undefined, { now: NOW, limits: { callBudget: 2 } });
    const s = await tight.call('report_orders_at_risk');
    expect(coverage(s).map((c) => c['status'])).toEqual([
      'read',
      'read',
      'skipped (budget)',
      'skipped (budget)',
    ]);
    expect(tight.fake.apiRequests).toHaveLength(2);
  });
});

describe('report_what_changed', () => {
  const FROM = '2026-12-07T12:00:00Z';

  it('counts and lists what changed, newest first', async () => {
    const t = await connect(new FakeMirakl(), undefined, { now: Date.parse('2026-12-08T12:00:00Z') });
    const r = await t.call('report_what_changed', { updated_from: '2026-12-01T12:00:00Z' });
    expect(r.isError, r.text).toBe(false);
    const counts = r.structured?.['counts'] as Array<Record<string, unknown>>;
    const n = (part: string) => counts.find((c) => c['part'] === part)?.['changed'];
    expect(n('orders')).toBe(1);
    expect(n('offers')).toBe(4);
    expect(n('product imports')).toBe(2);
    expect(n('offer imports')).toBe(2);
    expect(n('message threads')).toBe(2);
    expect(status(r, 'shops')).toBe('read');
    const rows = items(r);
    const dates = rows.map((x) => String(x['updated']));
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(rows.map((x) => x['kind'])).toEqual(
      expect.arrayContaining(['order', 'offer', 'thread', 'product_import', 'offer_import']),
    );
    expect(r.structured?.['ordersByState']).toEqual([{ state: 'WAITING_ACCEPTANCE', orders: 1 }]);
    expect(t.fake.apiRequests.length).toBeLessThanOrEqual(tool('report_what_changed')?.cost ?? 0);
  });

  it('counts shops updated and applies updated_to', async () => {
    const t = await connect(new FakeMirakl(), undefined, { now: Date.parse('2026-11-05T12:00:00Z') });
    const r = await t.call('report_what_changed', { updated_from: '2026-10-30T00:00:00Z' });
    const counts = r.structured?.['counts'] as Array<Record<string, unknown>>;
    expect(counts.find((c) => c['part'] === 'shops')?.['changed']).toBe(1);
    const capped = await t.call('report_what_changed', {
      updated_from: '2026-10-30T00:00:00Z',
      updated_to: '2026-11-01T00:00:00Z',
    });
    const c2 = capped.structured?.['counts'] as Array<Record<string, unknown>>;
    expect(c2.find((c) => c['part'] === 'shops')?.['changed']).toBe(0);
  });

  it('refuses a window more than 7 days back, with a hint', async () => {
    const t = await connect(new FakeMirakl(), undefined, { now: NOW });
    const r = await t.call('report_what_changed', { updated_from: '2026-12-01T00:00:00Z' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('7 days');
    expect(t.fake.apiRequests).toHaveLength(0);
    const missing = await t.call('report_what_changed', {});
    expect(missing.isError).toBe(true);
    const inverted = await t.call('report_what_changed', {
      updated_from: FROM,
      updated_to: '2026-12-01T00:00:00Z',
    });
    expect(inverted.isError).toBe(true);
  });

  it('pages the detail with a cursor while counts stay', async () => {
    const t = await connect(new FakeMirakl(), undefined, { now: Date.parse('2026-12-08T12:00:00Z') });
    const args = { updated_from: '2026-12-01T12:00:00Z', limit: 4 };
    const a = await t.call('report_what_changed', args);
    expect(items(a)).toHaveLength(4);
    const cursor = a.structured?.['nextCursor'] as string;
    const b = await t.call('report_what_changed', { ...args, cursor });
    expect(items(b)[0]).not.toEqual(items(a)[0]);
    expect(b.structured?.['counts']).toEqual(a.structured?.['counts']);
    const wrong = await t.call('report_what_changed', { ...args, limit: 5, cursor });
    expect(wrong.isError).toBe(true);
  });

  it('works for a seller: shops are operator only, offers are its own', async () => {
    const t = await connect(new FakeMirakl(), undefined, { now: Date.parse('2026-12-08T12:00:00Z') });
    const r = await t.call('report_what_changed', {
      connection: 'seller',
      updated_from: '2026-12-01T12:00:00Z',
    });
    expect(r.isError, r.text).toBe(false);
    expect(status(r, 'shops')).toBe('not granted');
    expect(
      items(r)
        .filter((x) => x['kind'] === 'offer')
        .every((x) => x['shop_id'] === 2001),
    ).toBe(true);
    const bad = await t.call('report_what_changed', {
      connection: 'seller',
      updated_from: FROM,
      shop_ids: [2001],
    });
    expect(bad.isError).toBe(true);
  });

  it('reports not granted, unavailable and skipped (budget) per part', async () => {
    const now = Date.parse('2026-12-08T12:00:00Z');
    const some = await connect(new FakeMirakl(), undefined, {
      now,
      tools: only('report_what_changed', 'search_orders'),
    });
    const r = await some.call('report_what_changed', { updated_from: '2026-12-01T12:00:00Z' });
    expect(status(r, 'orders')).toBe('read');
    expect(status(r, 'offers')).toBe('not granted');
    expect(status(r, 'message threads')).toBe('not granted');
    expect(some.fake.apiRequests.map((x) => x.path)).toEqual(['/orders']);

    const down = await connect(
      new FakeMirakl({ missing: ['/inbox/threads', '/offers/imports'] }),
      undefined,
      { now },
    );
    const d = await down.call('report_what_changed', { updated_from: '2026-12-01T12:00:00Z' });
    expect(status(d, 'message threads')).toBe('unavailable');
    expect(status(d, 'offer imports')).toBe('unavailable');
    expect(status(d, 'orders')).toBe('read');

    const tight = await connect(new FakeMirakl(), undefined, { now, limits: { callBudget: 3 } });
    const s = await tight.call('report_what_changed', { updated_from: '2026-12-01T12:00:00Z' });
    expect(coverage(s).map((c) => c['status'])).toEqual([
      'read',
      'read',
      'read',
      'skipped (budget)',
      'skipped (budget)',
      'skipped (budget)',
    ]);
    expect(tight.fake.apiRequests).toHaveLength(3);
  });

  it('marks threads partial when Mirakl has more pages', async () => {
    const now = Date.parse('2026-11-10T12:00:00Z');
    const t = await connect(new FakeMirakl(), undefined, { now });
    // The fake pages threads two at a time and has three: a window that includes all of them is partial.
    const r = await t.call('report_what_changed', { updated_from: '2026-11-03T12:00:00Z' });
    expect(status(r, 'message threads')).toBe('partial');
  });
});
