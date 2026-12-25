// SPDX-License-Identifier: Apache-2.0
// Offer, price and stock imports behind the existing import tools, and list_offers (P6-06, P6-07).
import { describe, expect, it } from 'vitest';
import { CORE_TOOLS, parseCsv } from '../src/index.ts';
import { FakeMirakl, testContext } from './harness/index.ts';
import { connect } from './helpers.ts';

const NOW = Date.parse('2026-12-14T12:00:00Z');

function tool(name: string) {
  const t = CORE_TOOLS.find((x) => x.name === name);
  if (t === undefined) throw new Error(name);
  return t;
}

/** Calls a handler directly, with a fixed clock (the connect helper uses the real one). */
async function direct(fake: FakeMirakl, name: string, args: Record<string, unknown>, connection = 'default') {
  const t = tool(name);
  const ctx = testContext({ fetch: fake.fetch, now: NOW });
  const out = await t.handler(t.inputSchema.parse({ connection, ...args }), ctx);
  return out as { text: string; structured?: Record<string, unknown> };
}

const within = (fake: FakeMirakl, name: string) =>
  expect(fake.apiRequests.length, name).toBeLessThanOrEqual(tool(name).cost);

describe('list_product_imports kinds', () => {
  it('lists offer imports with one row shape and the report flag', async () => {
    const t = await connect();
    const r = await t.call('list_product_imports', { kind: 'offers' });
    expect(r.isError, r.text).toBe(false);
    const items = r.structured?.['items'] as Array<Record<string, unknown>>;
    expect(items).toHaveLength(2);
    expect(items[1]).toMatchObject({
      import_id: 6002,
      shop_id: 2002,
      lines_read: 4,
      lines_ok: 2,
      lines_in_error: 2,
      has_error_report: true,
    });
    expect(t.fake.apiRequests.map((x) => x.path)).toEqual(['/offers/imports']);
    within(t.fake, 'list_product_imports');
  });

  it('lists price imports with text ids and derives lines read', async () => {
    const t = await connect();
    const r = await t.call('list_product_imports', { kind: 'prices', status: 'FAILED', shop_id: 2002 });
    expect(t.fake.apiRequests[0]?.query.get('status')).toBe('FAILED');
    const items = r.structured?.['items'] as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ import_id: 'pri-7002', lines_read: 1, lines_in_error: 1 });
    expect(r.text).toContain('1 failed');
  });

  it('asks an operator for the shop of price imports before any request; a seller needs none', async () => {
    const t = await connect();
    for (const [name, args] of [
      ['list_product_imports', { kind: 'prices' }],
      ['get_import_status', { kind: 'prices', import_id: 'pri-7002' }],
    ] as const) {
      const r = await t.call(name, args);
      expect(r.text, name).toMatch(/^MB_INPUT_INVALID/);
      expect(r.text, name).toContain('shop_id');
    }
    expect(t.fake.requests).toEqual([]);
    const seller = await t.call('list_product_imports', { connection: 'seller', kind: 'prices' });
    expect(seller.isError, seller.text).toBe(false);
    const own = await t.call('get_import_status', {
      connection: 'seller',
      kind: 'prices',
      import_id: 'pri-7001',
    });
    expect(own.isError, own.text).toBe(false);
  });

  it('refuses shop_id for an import kind that does not use it', async () => {
    const t = await connect();
    const r = await t.call('get_import_status', { kind: 'offers', import_id: 6002, shop_id: 2002 });
    expect(r.text).toMatch(/^MB_INPUT_INVALID/);
    expect(t.fake.requests).toEqual([]);
  });

  it('keeps products the default and unpaged', async () => {
    const t = await connect();
    const r = await t.call('list_product_imports');
    expect(t.fake.apiRequests[0]?.path).toBe('/products/imports');
    expect(r.structured?.['kind']).toBe('products');
    const bad = await t.call('list_product_imports', { cursor: 'abc' });
    expect(bad.isError).toBe(true);
  });

  it('pages offer imports with a cursor that is bound to the question', async () => {
    // The fake pages ten rows at a time; give it enough imports through the page token it understands.
    const t = await connect();
    const first = await t.call('list_product_imports', { kind: 'offers' });
    expect(first.structured?.['nextCursor']).toBeUndefined();
    const forged = await t.call('list_product_imports', { kind: 'offers', cursor: 'bm90LWEtY3Vyc29y' });
    expect(forged.isError).toBe(true);
    expect(forged.text).toContain('MB_CURSOR_INVALID');
  });

  it('sends the page token on the second page', async () => {
    // A fake whose first page ends with a token.
    const fake = new FakeMirakl();
    const real = fake.fetch;
    let n = 0;
    const wrapped = (async (url: string, init: RequestInit) => {
      const res = await real(url as never, init as never);
      if (url.includes('/offers/imports') && n++ === 0) {
        const body = (await res.json()) as Record<string, unknown>;
        return new Response(JSON.stringify({ ...body, next_page_token: 't1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return res;
    }) as typeof fake.fetch;
    const t = tool('list_product_imports');
    const ctx = testContext({ fetch: wrapped, now: NOW });
    const first = (await t.handler(t.inputSchema.parse({ kind: 'offers' }), ctx)) as {
      structured?: Record<string, unknown>;
    };
    const cursor = first.structured?.['nextCursor'] as string;
    expect(cursor).toBeTypeOf('string');
    await t.handler(
      t.inputSchema.parse({ kind: 'offers', cursor }),
      testContext({ fetch: wrapped, now: NOW }),
    );
    expect(fake.apiRequests.at(-1)?.query.get('page_token')).toBe('t1');
    // The same cursor for another kind is refused.
    await expect(
      t.handler(
        t.inputSchema.parse({ kind: 'prices', shop_id: 2002, cursor }),
        testContext({ fetch: wrapped, now: NOW }),
      ),
    ).rejects.toMatchObject({ code: 'MB_CURSOR_INVALID' });
  });

  it('degrades to a note when the operator API refuses the list', async () => {
    const t = await connect(new FakeMirakl({ missing: ['/offers/imports'] }));
    const r = await t.call('list_product_imports', { kind: 'offers' });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain('documented for sellers');
    expect(r.structured?.['items']).toEqual([]);
  });

  it('does not hide a refusal for a seller credential', async () => {
    const t = await connect(new FakeMirakl({ missing: ['/offers/imports'] }));
    const r = await t.call('list_product_imports', { connection: 'seller', kind: 'offers' });
    expect(r.isError).toBe(true);
  });

  it('shows only a seller their own offer imports', async () => {
    const t = await connect();
    const r = await t.call('list_product_imports', { connection: 'seller', kind: 'offers' });
    expect(((r.structured ?? {})['items'] as unknown[]).length).toBe(1);
  });
});

describe('get_import_status kinds', () => {
  it('reads an offer import and its report', async () => {
    const t = await connect();
    const r = await t.call('get_import_status', { kind: 'offers', import_id: 6002 });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain('The price must be greater than zero');
    expect(r.structured?.['errorReport']).toEqual({ lines: 3, shown: 3 });
    expect(t.fake.apiRequests.map((x) => x.path)).toEqual([
      '/offers/imports/6002',
      '/offers/imports/6002/error_report',
    ]);
    within(t.fake, 'get_import_status');
  });

  it('reads a price import by text id through the list and its report', async () => {
    const t = await connect();
    const r = await t.call('get_import_status', { kind: 'prices', import_id: 'pri-7002', shop_id: 2002 });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain('FAILED');
    expect(r.text).toContain('The price must be greater than zero');
    expect(t.fake.apiRequests[0]?.query.getAll('import_id')).toEqual(['pri-7002']);
    expect(t.fake.apiRequests[0]?.query.get('shop_id')).toBe('2002');
    expect(t.fake.apiRequests[1]?.path).toBe('/offers/pricing/imports/pri-7002/error_report');
    within(t.fake, 'get_import_status');
  });

  it('reads a stock import by text id', async () => {
    const t = await connect();
    const r = await t.call('get_import_status', { kind: 'stocks', import_id: 'sto-8001' });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain('The quantity must be zero or more');
    expect(t.fake.apiRequests.map((x) => x.path)).toEqual([
      '/offers/stock/imports/sto-8001/status',
      '/offers/stock/imports/sto-8001/error_report',
    ]);
  });

  it('skips the report when the import has none', async () => {
    const t = await connect();
    await t.call('get_import_status', { kind: 'prices', import_id: 'pri-7001', shop_id: 2001 });
    expect(t.fake.apiRequests).toHaveLength(1);
  });

  it('accepts a number for a text-id kind and refuses text for a numeric kind', async () => {
    const t = await connect();
    const bad = await t.call('get_import_status', { kind: 'offers', import_id: 'pri-7002' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('MB_INPUT_INVALID');
    expect(t.fake.apiRequests).toHaveLength(0);
    const digits = await t.call('get_import_status', { kind: 'offers', import_id: '6001' });
    expect(digits.isError, digits.text).toBe(false);
    const odd = await t.call('get_import_status', { kind: 'stocks', import_id: '../x' });
    expect(odd.isError).toBe(true);
    expect(t.fake.apiRequests).toHaveLength(1);
  });

  it('answers not found for an unknown price import id', async () => {
    const t = await connect();
    const r = await t.call('get_import_status', {
      connection: 'seller',
      kind: 'prices',
      import_id: 'pri-7002',
    });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('MB_NOT_FOUND');
  });

  it('degrades for an operator when the API is not exposed', async () => {
    const t = await connect(new FakeMirakl({ missing: ['/offers/stock/imports/sto-8001/status'] }));
    const r = await t.call('get_import_status', { kind: 'stocks', import_id: 'sto-8001' });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain('seller connection');
  });
});

describe('csv parser', () => {
  it('handles delimiters, quotes, BOM, CRLF and blank lines', () => {
    const a = parseCsv('﻿a,b,c\r\n1,"x,y",3\r\n\r\n4,"he said ""hi""\nthere",6\r\n');
    expect(a.delimiter).toBe(',');
    expect(a.header).toEqual(['a', 'b', 'c']);
    expect(a.records).toEqual([
      ['1', 'x,y', '3'],
      ['4', 'he said "hi"\nthere', '6'],
    ]);
    expect(parseCsv('a;b\n1;2').delimiter).toBe(';');
    expect(parseCsv('').records).toEqual([]);
    expect(parseCsv('"unterminated;x\n1;2').records).toBeDefined();
  });
});

describe('list_offers', () => {
  it('reads the delta since a date as one request', async () => {
    const fake = new FakeMirakl();
    const r = await direct(fake, 'list_offers', { updated_from: '2026-12-05T00:00:00Z' });
    const items = r.structured?.['items'] as Array<Record<string, unknown>>;
    expect(items.map((i) => i['offer_id'])).toEqual([3101, 3102]);
    expect(items[0]).toMatchObject({
      offer_sku: 'LH-LAMP-01',
      shop_id: 2002,
      price: 45,
      quantity: 5,
      active: true,
    });
    expect(items[1]).toMatchObject({ active: false, quantity: 0 });
    expect(r.structured).toMatchObject({ rowsRead: 2, rowsMatched: 2, rowsShown: 2 });
    expect(fake.apiRequests).toHaveLength(1);
    expect(fake.apiRequests[0]?.query.get('last_request_date')).toBe('2026-12-05T00:00:00Z');
    within(fake, 'list_offers');
  });

  it('caps the rows shown and says how many were read', async () => {
    const fake = new FakeMirakl();
    const r = await direct(fake, 'list_offers', { updated_from: '2026-12-01T00:00:00Z', limit: 2 });
    expect(r.structured).toMatchObject({ rowsRead: 4, rowsMatched: 4, rowsShown: 2 });
    expect(r.text).toContain('Showing 2 of 4');
  });

  it('filters by shop after reading and says so', async () => {
    const fake = new FakeMirakl();
    const r = await direct(fake, 'list_offers', { updated_from: '2026-12-01T00:00:00Z', shop_ids: [2001] });
    expect(((r.structured ?? {})['items'] as unknown[]).length).toBe(2);
    expect(r.text).toContain('applied to the 4 row(s) read');
    expect(fake.apiRequests[0]?.query.has('shop_ids')).toBe(false);
  });

  it('requires a date for an operator and bounds the window', async () => {
    const fake = new FakeMirakl();
    await expect(direct(fake, 'list_offers', {})).rejects.toMatchObject({ code: 'MB_INPUT_INVALID' });
    await expect(direct(fake, 'list_offers', { updated_from: '2026-10-01' })).rejects.toMatchObject({
      code: 'MB_INPUT_INVALID',
    });
    expect(fake.apiRequests).toHaveLength(0);
  });

  it('refuses a cursor on the unpaged delta', async () => {
    const fake = new FakeMirakl();
    await expect(
      direct(fake, 'list_offers', { updated_from: '2026-12-10', cursor: 'abc' }),
    ).rejects.toMatchObject({ code: 'MB_CURSOR_INVALID' });
  });

  it("pages a seller's own offers with an offset cursor", async () => {
    const t = await connect();
    const first = await t.call('list_offers', { connection: 'seller', limit: 1 });
    expect(first.isError, first.text).toBe(false);
    expect(first.structured?.['items']).toHaveLength(1);
    const cursor = first.structured?.['nextCursor'] as string;
    expect(cursor).toBeTypeOf('string');
    const second = await t.call('list_offers', { connection: 'seller', limit: 1, cursor });
    expect(t.fake.apiRequests.at(-1)?.query.get('offset')).toBe('1');
    expect(t.fake.apiRequests.at(-1)?.path).toBe('/offers');
    expect(second.structured?.['items']).toHaveLength(1);
    const other = await t.call('list_offers', { connection: 'seller', limit: 2, cursor });
    expect(other.text).toContain('MB_CURSOR_INVALID');
    // Four calls above: one request each.
    expect(t.fake.apiRequests.length).toBeLessThanOrEqual(3 * tool('list_offers').cost + 1);
  });

  it('lets a seller read the delta for the shop only, and refuses shop_ids', async () => {
    const fake = new FakeMirakl();
    const r = await direct(fake, 'list_offers', { updated_from: '2026-12-01T00:00:00Z' }, 'seller');
    expect(
      ((r.structured ?? {})['items'] as Array<{ shop_id: number }>).every((i) => i.shop_id === 2001),
    ).toBe(true);
    await expect(
      direct(fake, 'list_offers', { updated_from: '2026-12-01', shop_ids: [2002] }, 'seller'),
    ).rejects.toMatchObject({ code: 'MB_ROLE_UNSUPPORTED' });
  });
});
