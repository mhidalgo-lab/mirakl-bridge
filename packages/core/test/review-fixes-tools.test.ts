// SPDX-License-Identifier: Apache-2.0
// Regression tests for the review and security-audit findings on the Phase 6 tools (customer free text, offer
// export limits, seller scope, shop-name resolution, import status, shop documents, accounting, thread paging,
// reason codes, validators).
import { describe, expect, it } from 'vitest';
import { CORE_TOOLS, ConnectionSet, parseCsv, type ToolDefinition } from '../src/index.ts';
import { safeReasonCode } from '../src/mirakl/order-details.ts';
import { joinCodes } from '../src/tools/diagnostics/diagnose-order.ts';
import { OFFER_EXPORT_MAX_RECORDS, readOfferExport } from '../src/tools/offers/list-offers.ts';
import { FakeMirakl, operatorConnection, sellerConnection, testContext } from './harness/index.ts';
import { connect } from './helpers.ts';

const T1 = 'a1f0c3e2-0001-4b7a-9c11-000000000001';
const T2 = 'a1f0c3e2-0002-4b7a-9c11-000000000002';
const T3 = 'a1f0c3e2-0003-4b7a-9c11-000000000003';
const OFF = '(hidden: customer data off)';
const on = () => [{ ...operatorConnection(), customerData: true }];

/** Rewrites the fake's answer for paths matching `match`: return an object (JSON 200), a Response, or undefined. */
function intercept(
  fake: FakeMirakl,
  match: RegExp,
  rewrite: (body: Record<string, unknown>, url: URL) => unknown,
): void {
  const original = fake.fetch;
  Object.defineProperty(fake, 'fetch', {
    value: async (input: string, init?: RequestInit): Promise<Response> => {
      const response = await original(input, init);
      const url = new URL(input);
      if (!match.test(url.pathname)) return response;
      const body = (await response
        .clone()
        .json()
        .catch(() => ({}))) as Record<string, unknown>;
      const out = rewrite(body, url);
      if (out === undefined) return response;
      if (out instanceof Response) return out;
      return new Response(JSON.stringify(out), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
}

/** A list in structured output, empty when absent. */
const rows = <T = Record<string, unknown>>(
  r: { structured: Record<string, unknown> | undefined },
  key: string,
): T[] => (r.structured?.[key] ?? []) as T[];

const tool = (name: string): ToolDefinition => {
  const t = CORE_TOOLS.find((x) => x.name === name);
  if (t === undefined) throw new Error(name);
  return t;
};

async function direct(
  fake: FakeMirakl,
  name: string,
  args: Record<string, unknown>,
  extra: { connection?: string; grantedTools?: string[]; now?: number } = {},
) {
  const t = tool(name);
  const ctx = testContext({
    fetch: fake.fetch,
    grantedTools: extra.grantedTools ?? CORE_TOOLS.map((x) => x.name),
    ...(extra.now === undefined ? {} : { now: extra.now }),
  });
  const out = await t.handler(
    t.inputSchema.parse({ connection: extra.connection ?? 'default', ...args }),
    ctx,
  );
  return out as { text: string; structured?: Record<string, unknown> };
}

describe('1. customer free text follows the customer-data switch', () => {
  it('hides customer topics in list_threads and says how to turn customer data on', async () => {
    const t = await connect();
    const r = await t.call('list_threads');
    const items = r.structured?.['items'] as Array<{ thread_id: string; topic: string }>;
    expect(items.find((i) => i.thread_id === T1)?.topic).toBe(OFF);
    expect(items.find((i) => i.thread_id === T2)?.topic).toBe(OFF);
    expect(r.text).not.toContain('torn rainfly');
    expect(r.text).toContain('MB_CUSTOMER_DATA=true');
    expect(r.text).toContain('customerData: true');
    const all = await t.call('list_threads', { kind: 'operator' });
    expect(rows<{ topic: string }>(all, 'items')[0]?.topic).toBe('Missing company registration document');
  });

  it('shows the topics when customer data is on', async () => {
    const t = await connect(undefined, on());
    const r = await t.call('list_threads');
    expect(r.text).toContain('Tent arrived with a torn rainfly');
    expect(r.text).not.toContain(OFF);
  });

  it('hides customer message bodies and names in get_thread but keeps shop and operator words', async () => {
    const t = await connect();
    const r = await t.call('get_thread', { thread_id: T2 });
    const messages = r.structured?.['messages'] as Array<{
      body: string;
      sender: string;
      recipients: string;
    }>;
    expect(messages[0]).toMatchObject({ body: OFF, sender: OFF });
    expect(messages[1]?.body).toBe('Yes, a linen shade is included.');
    expect(messages[1]?.recipients).toBe(OFF);
    expect(r.text).not.toContain('Ada Pennywhistle');
    expect(r.text).not.toContain('Does the lamp come with its shade');
    expect(r.text).toContain('MB_CUSTOMER_DATA=true');
    const one = await t.call('get_thread', { thread_id: T1 });
    // The customer's attachment names are hidden too, and counted.
    expect(one.structured?.['attachments']).toEqual([]);
    expect(one.text).not.toContain('rainfly-tear.jpg');
    expect(one.text).toContain('1 attachment name(s) are hidden');
    const staff = await t.call('get_thread', { thread_id: T3 });
    expect(staff.text).toContain('Please upload your company registration document.');
    expect(staff.text).not.toContain(OFF);
  });

  it('shows everything when customer data is on', async () => {
    const t = await connect(undefined, on());
    const r = await t.call('get_thread', { thread_id: T2 });
    expect(r.text).toContain('Does the lamp come with its shade?');
    expect(r.text).toContain('Ada Pennywhistle');
    expect(r.text).not.toContain(OFF);
  });

  it('fails closed: a missing or unknown participant type counts as a customer', async () => {
    const fake = new FakeMirakl();
    intercept(fake, /\/inbox\/threads\/[0-9a-f-]+$/, (b) => ({
      ...b,
      topic: { value: 'Secret topic text' },
      current_participants: [
        { type: 'ROBOT', id: '77', display_name: 'Bot Name' },
        { display_name: 'No Type' },
      ],
      messages: [
        {
          id: 'm1',
          from: { type: 'ROBOT', display_name: 'Bot Name' },
          to: [{ display_name: 'No Type' }],
          body: 'robot words',
        },
        { id: 'm2', from: { display_name: 'No Type' }, to: [], body: 'untyped words' },
        { id: 'm3', from: { type: 'shop', display_name: 'Shop Person' }, to: [], body: 'shop words' },
      ],
    }));
    const r = await direct(fake, 'get_thread', { thread_id: T1 });
    expect(r.text).not.toContain('Secret topic text');
    expect(r.text).not.toContain('Bot Name');
    expect(r.text).not.toContain('No Type');
    expect(r.text).not.toContain('robot words');
    expect(r.text).not.toContain('untyped words');
    expect(r.text).toContain('shop words');
  });

  it('hides the return description in list_returns and get_order, and keeps other fields', async () => {
    const t = await connect();
    const r = await t.call('list_returns');
    const items = r.structured?.['items'] as Array<{ description?: string; reason_code?: string }>;
    expect(items[0]?.description).toBe(OFF);
    expect(r.text).not.toContain('Ordered too many stakes');
    expect(r.text).toContain('MB_CUSTOMER_DATA=true');
    const o = await t.call('get_order', {
      commercial_id: 'ORD-1001',
      include_returns: true,
      include_documents: true,
    });
    expect(o.text).not.toContain('Ordered too many stakes');
    expect(o.text).not.toContain('invoice-ORD-1001-A.pdf');
    const shown = await connect(undefined, on());
    expect(
      (await shown.call('get_order', { commercial_id: 'ORD-1001', include_documents: true })).text,
    ).toContain('invoice-ORD-1001-A.pdf');
    expect((await shown.call('list_returns')).text).toContain('Ordered too many stakes');
    expect(
      (await shown.call('get_order', { commercial_id: 'ORD-1001', include_returns: true })).text,
    ).toContain('Ordered too many stakes');
  });
});

describe('2. list_offers export limits', () => {
  it('turns a response over the cap into advice to move updated_from later', async () => {
    const t = await connect(new FakeMirakl(), undefined, {
      limits: { maxResponseBytes: 200 },
      now: Date.parse('2026-12-14T12:00:00Z'),
    });
    const r = await t.call('list_offers', { updated_from: '2026-12-01T00:00:00Z' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('MB_LIMIT_RESPONSE_TOO_LARGE');
    expect(r.text).toContain('updated_from');
    expect(r.text).not.toContain('fewer rows');
  });

  it('no longer claims the delta is capped by limit', () => {
    expect(tool('list_offers').description).not.toContain('capped by limit');
    expect(tool('list_offers').description).toContain('rows it read');
  });

  it('refuses a shop filter when the export has no shop id column', async () => {
    const fake = new FakeMirakl({ exportStyle: 'no-shop' });
    await expect(
      direct(
        fake,
        'list_offers',
        { updated_from: '2026-12-01T00:00:00Z', shop_ids: [2001] },
        { now: Date.parse('2026-12-14T12:00:00Z') },
      ),
    ).rejects.toMatchObject({ code: 'MB_UPSTREAM_ERROR' });
    const ok = await direct(
      fake,
      'list_offers',
      { updated_from: '2026-12-01T00:00:00Z' },
      { now: Date.parse('2026-12-14T12:00:00Z') },
    );
    expect(ok.structured).toMatchObject({ rowsRead: 4 });
  });

  it('reads renamed headers, skips whitespace-only lines and notes prices it could not parse', async () => {
    const fake = new FakeMirakl({ exportStyle: 'renamed' });
    const r = await direct(
      fake,
      'list_offers',
      { updated_from: '2026-12-01T00:00:00Z' },
      { now: Date.parse('2026-12-14T12:00:00Z') },
    );
    const items = r.structured?.['items'] as Array<Record<string, unknown>>;
    expect(items).toHaveLength(4);
    expect(items[0]).toMatchObject({
      offer_id: 3001,
      offer_sku: 'PP-TENT-2P',
      shop_id: 2001,
      quantity: 12,
      active: true,
    });
    expect(items[0]?.['price']).toBeUndefined();
    expect(items[1]?.['price']).toBe(30);
    expect(r.structured).toMatchObject({ unparsedPrices: 1 });
    expect(r.text).toContain('could not read as a plain number');
    const shop = await direct(
      fake,
      'list_offers',
      { updated_from: '2026-12-01T00:00:00Z', shop_ids: [2002] },
      { now: Date.parse('2026-12-14T12:00:00Z') },
    );
    expect(shop.structured).toMatchObject({ rowsMatched: 2 });
  });

  it('skips whitespace-only and delimiter-only lines in the CSV reader', () => {
    const p = parseCsv('a;b\n1;2\n   \n;;\n\t\n3;4\n');
    expect(p.records).toEqual([
      ['1', '2'],
      ['3', '4'],
    ]);
    // A quoted empty field is data, not a blank line.
    expect(parseCsv('a\n""\n').records).toEqual([['']]);
  });

  it('stops at the record cap and marks the export truncated', () => {
    const p = parseCsv('a;b\n1;1\n2;2\n3;3\n4;4\n', { maxRecords: 2 });
    expect(p.records).toHaveLength(2);
    expect(p.truncated).toBe(true);
    expect(parseCsv('a;b\n1;1\n2;2\n', { maxRecords: 2 }).truncated).toBe(false);
    const big = `offer-id;price\n${Array.from({ length: OFFER_EXPORT_MAX_RECORDS + 5 }, (_, i) => `${i};1.5`).join('\n')}\n`;
    const read = readOfferExport(big);
    expect(read?.truncated).toBe(true);
    expect(read?.rows).toHaveLength(OFFER_EXPORT_MAX_RECORDS);
  });
});

describe('3. seller scope', () => {
  it('refuses shop_id and shop_name on list_product_imports for a seller, before any request', async () => {
    const t = await connect();
    for (const kind of ['products', 'offers', 'prices'] as const) {
      const r = await t.call('list_product_imports', { connection: 'seller', kind, shop_id: 2002 });
      expect(r.isError, kind).toBe(true);
      expect(r.text).toContain('MB_ROLE_UNSUPPORTED');
    }
    expect(t.fake.apiRequests).toHaveLength(0);
    const ok = await t.call('list_product_imports', { connection: 'seller', kind: 'offers' });
    expect(ok.isError, ok.text).toBe(false);
  });

  it('lets a seller filter returns by commercial id (RT11 documents it for sellers)', async () => {
    const t = await connect();
    const r = await t.call('list_returns', { connection: 'seller', commercial_id: 'ORD-1001' });
    expect(r.isError, r.text).toBe(false);
    expect(r.structured?.['items']).toHaveLength(1);
    expect(tool('list_returns').description).not.toMatch(/operator only/i);
  });
});

describe('4. shop name resolution', () => {
  it('says when the match was partial, not when it was exact', async () => {
    const t = await connect();
    const partial = await t.call('get_shop', { shop_name: 'Pine' });
    expect(partial.isError, partial.text).toBe(false);
    expect(partial.text).toContain('matched only part of a shop name');
    const exact = await t.call('get_shop', { shop_name: 'Pine & Pebble Outfitters' });
    expect(exact.text).not.toContain('matched only part');
  });

  it('says when the shop list was cut at the page cap', async () => {
    const fake = new FakeMirakl();
    intercept(fake, /\/shops$/, (_b, url) => {
      const offset = Number(url.searchParams.get('offset') ?? 0);
      return {
        shops: Array.from({ length: 100 }, (_, i) => ({
          shop_id: 5000 + offset + i,
          shop_name: offset + i === 0 ? 'Pine & Pebble Outfitters' : `Filler ${offset + i}`,
        })),
        total_count: 500,
      };
    });
    const t = await connect(fake);
    const r = await t.call('list_offers', {
      updated_from: new Date(Date.now() - 86_400_000).toISOString(),
      shop_name: 'Pine & Pebble Outfitters',
    });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain('first 200 shops only');
  });

  it('refuses a name when the caller does not hold list_shops', async () => {
    const t = await connect(undefined, undefined, {
      tools: CORE_TOOLS.filter((x) => x.name !== 'list_shops'),
    });
    const r = await t.call('get_shop', { shop_name: 'Lumen Home Goods' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('list_shops');
    expect(r.text).toContain('shop id');
    expect(t.fake.apiRequests.some((q) => q.path === '/shops')).toBe(false);
  });

  it('keys the name cache on the credential id of the connection', async () => {
    expect(operatorConnection().credentialId).toBe('connection:default');
    expect(sellerConnection().credentialId).not.toBe(operatorConnection().credentialId);
  });
});

describe('5. get_import_status', () => {
  it('answers NotFound when the price list returns another import id', async () => {
    const fake = new FakeMirakl();
    intercept(fake, /\/offers\/pricing\/imports$/, (b) => b);
    const t = await connect(fake);
    const wrongOne = new FakeMirakl();
    intercept(wrongOne, /\/offers\/pricing\/imports$/, () => ({
      data: [{ import_id: 'pri-9999', status: 'COMPLETE', shop_id: 2001, has_error_report: false }],
    }));
    const w = await connect(wrongOne);
    const r = await w.call('get_import_status', {
      connection: 'seller',
      kind: 'prices',
      import_id: 'pri-7001',
    });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('MB_NOT_FOUND');
    const good = await t.call('get_import_status', { kind: 'prices', import_id: 'pri-7001', shop_id: 2001 });
    expect(good.isError, good.text).toBe(false);
  });

  it('does not swallow an authentication failure on the error report read', async () => {
    const fake = new FakeMirakl();
    intercept(
      fake,
      /\/offers\/pricing\/imports\/pri-7002\/error_report$/,
      () =>
        new Response(JSON.stringify({ message: 'Unauthorized' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const t = await connect(fake);
    const r = await t.call('get_import_status', { kind: 'prices', import_id: 'pri-7002', shop_id: 2002 });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('MB_UPSTREAM_AUTH');
  });
});

describe('6. get_shop degrades when shop documents are unavailable', () => {
  for (const status of [403, 404]) {
    it(`notes it on ${status} and marks documents unavailable`, async () => {
      const fake = new FakeMirakl();
      intercept(
        fake,
        /\/shops\/documents$/,
        () =>
          new Response(JSON.stringify({ message: 'no' }), {
            status,
            headers: { 'content-type': 'application/json' },
          }),
      );
      const t = await connect(fake);
      const r = await t.call('get_shop', { shop_id: 2001 });
      expect(r.isError, r.text).toBe(false);
      expect(r.structured?.['documentsAvailable']).toBe(false);
      expect(r.structured?.['documents']).toEqual([]);
      expect(r.text).toContain('Shop documents could not be read');
      expect((r.structured?.['shop'] as Record<string, unknown> | undefined)?.['shop_id']).toBe(2001);
    });
  }
});

describe('7. accounting documents', () => {
  const accounting = () => [{ ...operatorConnection(), accounting: true }];

  it('sends no type by default, and refuses ALL', async () => {
    const t = await connect(new FakeMirakl(), accounting());
    const r = await t.call('list_accounting_documents');
    expect(r.isError, r.text).toBe(false);
    expect(t.fake.apiRequests[0]?.query.has('type')).toBe(false);
    const all = await t.call('list_accounting_documents', { kind: 'ALL' });
    expect(all.isError).toBe(true);
    const credit = await t.call('list_accounting_documents', { kind: 'MANUAL_CREDIT' });
    expect(t.fake.apiRequests.at(-1)?.query.get('type')).toBe('MANUAL_CREDIT');
    expect(credit.structured?.['items']).toHaveLength(1);
  });

  it('makes a date-only created_to cover the whole day and leaves a date-time alone', async () => {
    const t = await connect(new FakeMirakl(), accounting());
    const day = await t.call('list_accounting_documents', { created_to: '2026-11-30' });
    expect(t.fake.apiRequests.at(-1)?.query.get('end_date')).toBe('2026-11-30T23:59:59Z');
    expect(rows(day, 'items').length).toBe(2);
    await t.call('list_accounting_documents', { created_to: '2026-11-30T10:00:00Z' });
    expect(t.fake.apiRequests.at(-1)?.query.get('end_date')).toBe('2026-11-30T10:00:00Z');
  });

  it('keeps the issuer type but not the issuer text', async () => {
    const t = await connect(new FakeMirakl(), accounting());
    const r = await t.call('list_accounting_documents', { kind: 'MANUAL_CREDIT' });
    const item = rows(r, 'items')[0];
    expect(item?.['issuer_type']).toBe('OPERATOR');
    expect(item).not.toHaveProperty('issuer');
    expect(JSON.stringify(r.structured)).not.toContain('Harbor Lane finance');
  });
});

describe('8. list_threads next page token', () => {
  it('stops paging with a note when the token is not usable', async () => {
    const fake = new FakeMirakl();
    intercept(fake, /\/inbox\/threads$/, (b) => ({ ...b, next_page_token: 'has a space\nand newline' }));
    const t = await connect(fake);
    const r = await t.call('list_threads');
    expect(r.isError, r.text).toBe(false);
    expect(r.structured?.['nextCursor']).toBeUndefined();
    expect(r.text).toContain('paging stops here');
  });
});

describe('9. reason codes, refunds and returns in orders', () => {
  it('accepts digits and hyphens in a reason code and nothing odd', () => {
    expect(safeReasonCode('REASON-12_B')).toBe('REASON-12_B');
    expect(safeReasonCode('bad code')).toBeUndefined();
    expect(safeReasonCode('A'.repeat(41))).toBeUndefined();
  });

  it('joins at most five codes', () => {
    expect(joinCodes(['A', 'B'])).toBe('A, B');
    expect(joinCodes(['A', 'B', 'C', 'D', 'E', 'F', 'G'])).toBe('A, B, C, D, E and 2 more');
  });

  it('reports refund totals per state instead of one sum', async () => {
    const fake = new FakeMirakl();
    intercept(fake, /\/orders$/, (b) => ({
      ...b,
      orders: (b['orders'] as Array<Record<string, unknown>>).map((o) => ({
        ...o,
        order_lines: (o['order_lines'] as Array<Record<string, unknown>>).map((l, i) =>
          i === 0
            ? {
                ...l,
                refunds: [
                  { id: 'r1', amount: 10, state: 'REFUNDED', reason_code: 'R-1' },
                  { id: 'r2', amount: 4, state: 'WAITING_REFUND', reason_code: 'R-2' },
                  { id: 'r3', amount: 6, state: 'REFUNDED', reason_code: 'R-3' },
                ],
              }
            : l,
        ),
      })),
    }));
    const t = await connect(fake);
    const r = await t.call('diagnose_order', { order_id: 'ORD-1001-A' });
    const detail = rows<{ check: string; detail: string }>(r, 'checks').find(
      (c) => c.check === 'refunds and cancellations',
    )?.detail;
    expect(detail).toContain('REFUNDED 46');
    expect(detail).toContain('WAITING_REFUND 4');
    expect(detail).not.toContain('totalling');
  });

  it('notes when returns could not be looked up for lack of a commercial id', async () => {
    const fake = new FakeMirakl();
    intercept(fake, /\/orders$/, (b) => ({
      ...b,
      orders: (b['orders'] as Array<Record<string, unknown>>).map(({ commercial_id: _c, ...o }) => o),
    }));
    const t = await connect(fake);
    const r = await t.call('get_order', { order_id: 'ORD-1001-A', include_returns: true });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain('no order carries a commercial id');
    expect(t.fake.apiRequests.some((q) => q.path === '/returns')).toBe(false);
  });

  it('reads returns in get_order only for a caller who holds list_returns', async () => {
    const t = await connect(undefined, undefined, {
      tools: CORE_TOOLS.filter((x) => x.name !== 'list_returns'),
    });
    const r = await t.call('get_order', { order_id: 'ORD-1001-A', include_returns: true });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain('does not grant list_returns');
    expect(t.fake.apiRequests.some((q) => q.path === '/returns')).toBe(false);
  });
});

describe('10. validators', () => {
  it('refuses odd connection names and loose date-times before any request', async () => {
    const t = await connect();
    for (const connection of ['Bad Name', '<script>', '1abc', 'x'.repeat(33), 'a/b']) {
      const r = await t.call('whoami', { connection });
      const q = await t.call('list_threads', { connection });
      expect(q.isError, connection).toBe(true);
      void r;
    }
    for (const updated_from of [
      '2026-01-01T1:2',
      '2026-01-01T::::::',
      '2026-01-01Tab:cd',
      '2026-1-1',
      '2026-01-01T12:00:00.1234567890Z',
    ]) {
      const q = await t.call('list_threads', { updated_from });
      expect(q.isError, updated_from).toBe(true);
    }
    for (const updated_from of [
      '2026-01-01',
      '2026-01-01T12:00',
      '2026-01-01T12:00:00Z',
      '2026-01-01T12:00:00.123+02:00',
    ]) {
      const q = await t.call('list_threads', { updated_from });
      expect(q.isError, `${updated_from}: ${q.text}`).toBe(false);
    }
    expect(t.fake.apiRequests.length).toBe(4);
  });

  it('does not echo a malformed connection name', () => {
    const set = new ConnectionSet([operatorConnection()]);
    expect(() => set.get('<img src=x onerror=1>')).toThrow(/no connection with that name/);
    try {
      set.get('<img src=x onerror=1>');
    } catch (e) {
      expect(String((e as Error).message)).not.toContain('<img');
    }
    expect(() => set.get('nope')).toThrow(/no connection named "nope"/);
  });
});
