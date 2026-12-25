// SPDX-License-Identifier: Apache-2.0
// Composite reports: shop health and import triage, over the fake marketplace.
import { describe, expect, it } from 'vitest';
import { CORE_TOOLS } from '../src/index.ts';
import { categorise, normaliseReason, parseReport } from '../src/tools/reports/import-triage.ts';
import { healthScore } from '../src/tools/reports/shop-health.ts';
import { FakeMirakl } from './harness/index.ts';
import { connect as connectAt } from './helpers.ts';

/** A fixed "now" inside the fixtures' dates: the reports' default windows are relative to the clock. */
const NOW = Date.parse('2026-12-08T12:00:00Z');
const connect = (...[fake, connections, options]: Parameters<typeof connectAt>) =>
  connectAt(fake, connections, { now: NOW, ...options });

type Item = Record<string, unknown>;
const items = (r: { structured: Record<string, unknown> | undefined }): Item[] =>
  (r.structured?.['items'] ?? []) as Item[];
const coverage = (r: { structured: Record<string, unknown> | undefined }): Item[] =>
  (r.structured?.['coverage'] ?? []) as Item[];
const status = (r: { structured: Record<string, unknown> | undefined }, part: string) =>
  coverage(r).find((c) => String(c['part']).startsWith(part))?.['status'];
const only = (...names: string[]) => CORE_TOOLS.filter((t) => names.includes(t.name));

/** Text outside every envelope block. */
const outside = (text: string): string =>
  text.replace(/<untrusted-data id="([0-9a-f]{16})"[^>]*>[\s\S]*?<\/untrusted-data id="\1">/g, '');

describe('report_shop_health', () => {
  it('reports one shop with counts and who must act', async () => {
    const t = await connect();
    const r = await t.call('report_shop_health', { shop_id: 2001 });
    expect(r.isError, r.text).toBe(false);
    const [row] = items(r);
    expect(row).toMatchObject({
      shop_id: 2001,
      state: 'OPEN',
      waiting_acceptance: 0,
      late_shipping: 1,
      open_incidents: 1,
      failed_imports: 1,
      offers: 3,
      who_must_act: 'SHOP',
    });
    expect(row?.['issues']).toBe('LATE_SHIPPING,OPEN_INCIDENT,FAILED_IMPORTS');
    expect(coverage(r).every((c) => c['status'] === 'read')).toBe(true);
    expect(r.text).toContain('Refunds are not included');
  });

  it('ranks the worst shops by the documented score and drops shops scoring 0', async () => {
    const t = await connect();
    const r = await t.call('report_shop_health', {});
    expect(items(r).map((i) => i['shop_id'])).toEqual([2001, 2003, 2002]);
    const suspended = items(r)[1];
    expect(suspended?.['who_must_act']).toBe('OPERATOR');
    expect(suspended?.['issues']).toBe('SHOP_NOT_OPEN');
    const limited = await t.call('report_shop_health', { limit: 1 });
    expect(items(limited).map((i) => i['shop_id'])).toEqual([2001]);
    expect(healthScore({ late: 1, incidents: 1, waiting: 0, failedImports: 0, notOpen: false })).toBe(6);
  });

  it('stays within its declared cost, for one shop and for the marketplace', async () => {
    const cost = CORE_TOOLS.find((x) => x.name === 'report_shop_health')?.cost ?? 0;
    for (const args of [{}, { shop_id: 2002 }, { limit: 20 }]) {
      const fake = new FakeMirakl();
      const t = await connect(fake);
      const r = await t.call('report_shop_health', args);
      expect(r.isError, r.text).toBe(false);
      expect(fake.apiRequests.length).toBeLessThanOrEqual(cost);
    }
  });

  it('keeps shop names out of the summary and notes', async () => {
    const t = await connect();
    const r = await t.call('report_shop_health', {});
    expect(r.text).toContain('Pine & Pebble Outfitters');
    expect(outside(r.text)).not.toContain('Pine & Pebble');
    expect(outside(r.text)).not.toContain('Lumen Home');
  });

  it('says "not granted" for a part whose tool the caller does not hold', async () => {
    const t = await connect(undefined, undefined, {
      tools: only('report_shop_health', 'list_shops', 'list_product_imports'),
    });
    const r = await t.call('report_shop_health', { shop_id: 2001 });
    expect(r.isError, r.text).toBe(false);
    expect(status(r, 'orders waiting')).toBe('not granted');
    expect(status(r, 'orders with an open incident')).toBe('not granted');
    expect(status(r, 'shops')).toBe('read');
    expect(items(r)[0]?.['late_shipping']).toBe('unknown');
    expect(t.fake.apiRequests.every((q) => !q.path.startsWith('/orders'))).toBe(true);
  });

  it('says "unavailable" when an optional API answers 404', async () => {
    const t = await connect(new FakeMirakl({ missing: ['/offers/imports'] }));
    const r = await t.call('report_shop_health', { shop_id: 2002 });
    expect(r.isError, r.text).toBe(false);
    expect(status(r, 'offer imports')).toBe('unavailable');
    expect(status(r, 'product imports')).toBe('read');
    // Product imports still count: 5002 failed for shop 2002.
    expect(items(r)[0]?.['failed_imports']).toBe(1);
  });

  it('skips parts when the call budget runs out instead of failing', async () => {
    const t = await connect(undefined, undefined, { limits: { callBudget: 3 } });
    const r = await t.call('report_shop_health', {});
    expect(r.isError, r.text).toBe(false);
    const skipped = coverage(r).filter((c) => c['status'] === 'skipped (budget)');
    expect(skipped.length).toBe(3);
    expect(t.fake.apiRequests.length).toBeLessThanOrEqual(3);
  });

  it('refuses a seller credential before any request', async () => {
    const t = await connect();
    const r = await t.call('report_shop_health', { connection: 'seller' });
    expect(r.isError).toBe(true);
    expect(t.fake.apiRequests.length).toBe(0);
  });

  it('reports an unknown shop as not found', async () => {
    const t = await connect();
    const r = await t.call('report_shop_health', { shop_id: 9999 });
    expect(r.isError).toBe(true);
  });
});

describe('report_import_triage', () => {
  it('groups error lines by reason across imports and gives a next step per group', async () => {
    const t = await connect();
    const r = await t.call('report_import_triage', { limit: 5 });
    expect(r.isError, r.text).toBe(false);
    const groups = (r.structured?.['groups'] ?? []) as Item[];
    expect(groups.length).toBeGreaterThan(0);
    const codes = groups.map((g) => g['error_code']);
    // Product report has two lines with code 1000, one with 1001: grouped by code.
    const g1000 = groups.find((g) => g['error_code'] === '1000');
    expect(g1000?.['lines']).toBe(2);
    expect(codes).toContain('1001');
    const valueGroup = groups.find((g) => g['error_code'] === '1001');
    expect(valueGroup?.['category']).toBe('VALUE_NOT_ALLOWED');
    expect(String(valueGroup?.['next_step'])).toContain('list_value_lists');
    expect(items(r).map((i) => i['import_id'])).toEqual(expect.arrayContaining([5002, 5003, 6002]));
  });

  it('keeps error text inside the envelope', async () => {
    const t = await connect();
    const r = await t.call('report_import_triage', { limit: 5 });
    expect(r.text).toContain('violet');
    expect(outside(r.text)).not.toContain('violet');
    expect(outside(r.text)).not.toContain('LH-LAMP');
    expect(outside(r.text)).not.toContain('The attribute');
  });

  it('reads prices on request and caps the reports it reads', async () => {
    const fake = new FakeMirakl();
    const t = await connect(fake);
    const r = await t.call('report_import_triage', { kind: 'prices', shop_id: 2002 });
    expect(r.isError, r.text).toBe(false);
    expect(items(r).map((i) => i['import_id'])).toEqual(['pri-7002']);
    expect(fake.apiRequests.some((q) => q.path.includes('/pricing/imports/pri-7002/error_report'))).toBe(
      true,
    );
    const capped = await connect(new FakeMirakl());
    const c = await capped.call('report_import_triage', { limit: 1 });
    expect(coverage(c).find((x) => String(x['part']).startsWith('error reports'))?.['status']).toBe(
      'partial',
    );
    expect(capped.fake.apiRequests.filter((q) => q.path.includes('error_report')).length).toBe(1);
  });

  it('refuses prices for an operator without a shop, before any request', async () => {
    const t = await connect(new FakeMirakl());
    const r = await t.call('report_import_triage', { kind: 'prices' });
    expect(r.text).toMatch(/^MB_INPUT_INVALID/);
    expect(r.text).toContain('shop_id');
    expect(t.fake.requests).toEqual([]);
  });

  it('stays within its declared cost', async () => {
    const cost = CORE_TOOLS.find((x) => x.name === 'report_import_triage')?.cost ?? 0;
    // Two import lists and five error reports.
    expect(cost).toBe(7);
    for (const args of [
      {},
      { limit: 5 },
      { kind: 'prices', shop_id: 2002, limit: 5 },
      { kind: 'offers', limit: 5 },
    ]) {
      const fake = new FakeMirakl();
      const t = await connect(fake);
      const r = await t.call('report_import_triage', args);
      expect(r.isError, r.text).toBe(false);
      expect(fake.apiRequests.length).toBeLessThanOrEqual(cost);
    }
  });

  it('works for a seller connection and with a shop filter', async () => {
    const t = await connect();
    const r = await t.call('report_import_triage', { connection: 'seller' });
    expect(r.isError, r.text).toBe(false);
    const op = await t.call('report_import_triage', { shop_id: 2002 });
    expect(op.isError, op.text).toBe(false);
  });

  it('says "not granted" and "unavailable" instead of failing', async () => {
    const t = await connect(undefined, undefined, {
      tools: only('report_import_triage', 'list_product_imports'),
    });
    const r = await t.call('report_import_triage', {});
    expect(r.isError, r.text).toBe(false);
    expect(status(r, 'error reports')).toBe('not granted');
    const noList = await connect(undefined, undefined, { tools: only('report_import_triage') });
    const n = await noList.call('report_import_triage', {});
    expect(status(n, 'products')).toBe('not granted');
    expect(noList.fake.apiRequests.length).toBe(0);
    const missing = await connect(new FakeMirakl({ missing: ['/offers/imports'] }));
    const u = await missing.call('report_import_triage', {});
    expect(u.isError, u.text).toBe(false);
    expect(status(u, 'offers')).toBe('unavailable');
    expect(status(u, 'products')).toBe('read');
  });

  it('skips parts when the call budget is small', async () => {
    const t = await connect(undefined, undefined, { limits: { callBudget: 2 } });
    const r = await t.call('report_import_triage', { limit: 5 });
    expect(r.isError, r.text).toBe(false);
    expect(coverage(r).some((c) => c['status'] === 'skipped (budget)' || c['status'] === 'partial')).toBe(
      true,
    );
    expect(t.fake.apiRequests.length).toBeLessThanOrEqual(2);
  });
});

describe('report helpers', () => {
  it('masks numbers, ids and quoted values in reasons', () => {
    expect(normaliseReason('Value "violet" is not allowed for line 12 (LH-LAMP-02)')).toBe(
      'Value <x> is not allowed for line <n> (<n>)',
    );
  });

  it('parses semicolon and comma reports and finds the code column', () => {
    expect(parseReport('sku;error-code;error-message\nA;1000;Missing x')).toEqual([
      { code: '1000', message: 'Missing x' },
    ]);
    expect(parseReport('sku,error-message\nA,"Bad, value"')).toEqual([
      { code: undefined, message: 'Bad, value' },
    ]);
    expect(parseReport('')).toEqual([]);
  });

  it('categorises messages in a fixed order', () => {
    expect(categorise('The value violet is not in the list colors').code).toBe('VALUE_NOT_ALLOWED');
    expect(categorise('The attribute title is required').code).toBe('MISSING_VALUE');
    expect(categorise('something odd').code).toBe('OTHER');
  });
});
