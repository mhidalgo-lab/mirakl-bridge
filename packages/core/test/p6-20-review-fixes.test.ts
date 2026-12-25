// SPDX-License-Identifier: Apache-2.0
// Regression tests for the P6-20 review fixes in tools and reports.
import { afterEach, describe, expect, it } from 'vitest';
import {
  bindingHash,
  buildUrl,
  CORE_TOOLS,
  type Connection,
  decodeCursor,
  encodeCursor,
  makeConnection,
  Secret,
} from '../src/index.ts';
import { PRICE_IMPORT_ERRORS } from '../src/mirakl/operations.ts';
import { normaliseDateTime } from '../src/tools/common.ts';
import { FAKE_API_BASE, FAKE_OPERATOR_KEY, FakeMirakl, sellerConnection } from './harness/index.ts';
import { type CallResult, connect } from './helpers.ts';

type Row = Record<string, unknown>;
const rowsOf = (r: CallResult, key = 'items') => (r.structured?.[key] ?? []) as Row[];
const status = (r: CallResult, part: string) =>
  rowsOf(r, 'coverage').find((c) => String(c['part']).startsWith(part))?.['status'];
const NOW = Date.parse('2026-12-08T12:00:00Z');
const FROM = '2026-12-02T00:00:00Z';

const operatorWith = (shopAllowlist?: readonly number[], extra: Partial<Connection> = {}): Connection =>
  makeConnection({
    name: 'default',
    apiBase: FAKE_API_BASE,
    role: 'operator',
    auth: { kind: 'bearer', secret: new Secret(FAKE_OPERATOR_KEY) },
    ...(shopAllowlist === undefined ? {} : { shopAllowlist }),
    ...extra,
  });

/** A fake whose fetch answers some requests itself. */
function intercepting(fake: FakeMirakl, answer: (url: URL) => Response | undefined): FakeMirakl {
  const wrapped = Object.create(fake) as FakeMirakl;
  Object.defineProperty(wrapped, 'fetch', {
    value: async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const own = answer(url);
      if (own !== undefined) {
        fake.requests.push({
          method: 'GET',
          url: input,
          path: url.pathname.replace(/^\/api/, ''),
          query: url.searchParams,
          headers: {},
          body: '',
        });
        return own;
      }
      return fake.fetch(input, init);
    },
  });
  return wrapped;
}

describe('seller refusal of shop_id (hard rule 10)', () => {
  it('report_import_triage refuses shop_id for a seller before any request', async () => {
    const t = await connect(undefined, [sellerConnection()]);
    const r = await t.call('report_import_triage', { shop_id: 2002 });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('MB_ROLE_UNSUPPORTED');
    expect(t.fake.apiRequests).toHaveLength(0);
  });

  it('every tool that declares shop_id refuses it for a seller before any request', async () => {
    const withShopId = CORE_TOOLS.filter((d) => 'shop_id' in (d.inputSchema as { shape: object }).shape);
    expect(withShopId.length).toBeGreaterThan(3);
    for (const d of withShopId) {
      const t = await connect(undefined, [sellerConnection()]);
      const kind = d.name === 'get_import_status' ? { kind: 'prices' } : {};
      const r = await t.call(d.name, { shop_id: 2002, order_id: 'ORD-1001-A', import_id: 1, ...kind });
      expect(r.isError, d.name).toBe(true);
      expect(r.text, d.name).toMatch(/MB_ROLE_UNSUPPORTED|MB_TOOL_DISABLED/);
      expect(t.fake.apiRequests, d.name).toHaveLength(0);
    }
  });
});

describe('composites keep the parts already read', () => {
  it('report_what_changed marks a part that fails with 503 and returns the rest', async () => {
    const fake = intercepting(new FakeMirakl(), (u) =>
      u.pathname.endsWith('/shops')
        ? new Response(JSON.stringify({ status: 503, message: 'down' }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          })
        : undefined,
    );
    const t = await connect(fake, undefined, { now: NOW });
    const r = await t.call('report_what_changed', { updated_from: FROM });
    expect(r.isError, r.text).toBe(false);
    expect(status(r, 'shops')).toBe('unavailable');
    expect(status(r, 'orders')).toBe('read');
    expect(rowsOf(r, 'counts').some((c) => c['part'] === 'orders')).toBe(true);
  });

  it('report_what_changed marks a part that is rate limited (429)', async () => {
    const fake = intercepting(new FakeMirakl(), (u) =>
      u.pathname.endsWith('/threads')
        ? new Response(JSON.stringify({ status: 429, message: 'slow down' }), {
            status: 429,
            headers: { 'content-type': 'application/json', 'retry-after': '60' },
          })
        : undefined,
    );
    const t = await connect(fake, undefined, { now: NOW });
    const r = await t.call('report_what_changed', { updated_from: FROM });
    expect(r.isError, r.text).toBe(false);
    expect(status(r, 'message threads')).toBe('unavailable');
    expect(status(r, 'orders')).toBe('read');
  });

  it('report_orders_at_risk and report_import_triage keep what they read when one read fails', async () => {
    const down = () =>
      new Response(JSON.stringify({ status: 503, message: 'down' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    let n = 0;
    const risk = await connect(
      intercepting(new FakeMirakl(), (u) =>
        u.pathname.endsWith('/orders') && ++n >= 3 ? down() : undefined,
      ),
      undefined,
      { now: NOW },
    );
    const a = await risk.call('report_orders_at_risk');
    expect(a.isError, a.text).toBe(false);
    expect(rowsOf(a, 'coverage').some((c) => c['status'] === 'unavailable')).toBe(true);
    expect(rowsOf(a, 'coverage').some((c) => c['status'] === 'read')).toBe(true);

    const triage = await connect(
      intercepting(new FakeMirakl(), (u) => (u.pathname.endsWith('/error_report') ? down() : undefined)),
    );
    const b = await triage.call('report_import_triage');
    expect(b.isError, b.text).toBe(false);
    expect(status(b, 'products import list')).toBe('read');
  });

  it('an authentication failure still fails the report', async () => {
    const fake = intercepting(new FakeMirakl(), (u) =>
      u.pathname.endsWith('/shops')
        ? new Response(JSON.stringify({ status: 401, message: 'no' }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          })
        : undefined,
    );
    const t = await connect(fake, undefined, { now: NOW });
    const r = await t.call('report_what_changed', { updated_from: FROM });
    expect(r.isError).toBe(true);
  });
});

describe('paged composites say rows may shift', () => {
  it('report_orders_at_risk adds the note on a cursor page only', async () => {
    const t = await connect(undefined, undefined, { now: NOW });
    const first = await t.call('report_orders_at_risk', { limit: 1 });
    expect(first.text).not.toContain('rows may shift');
    const cursor = first.structured?.['nextCursor'] as string | undefined;
    if (cursor === undefined) return;
    const second = await t.call('report_orders_at_risk', { limit: 1, cursor });
    expect(second.text).toContain('rows may shift');
  });
});

describe('report_what_changed imports follow shop_ids for an unscoped operator', () => {
  it('passes one shop upstream', async () => {
    const t = await connect(undefined, undefined, { now: NOW });
    const r = await t.call('report_what_changed', { updated_from: FROM, shop_ids: [2001] });
    expect(r.isError, r.text).toBe(false);
    const imports = t.fake.apiRequests.filter((q) => q.path.endsWith('/imports'));
    expect(imports.length).toBeGreaterThan(0);
    for (const q of imports) expect(q.query.get('shop_id')).toBe('2001');
  });

  it('drops rows of other shops and says so when several are given', async () => {
    const t = await connect(undefined, undefined, { now: NOW });
    const r = await t.call('report_what_changed', { updated_from: FROM, shop_ids: [2001, 2002] });
    expect(r.isError, r.text).toBe(false);
    for (const q of t.fake.apiRequests.filter((x) => x.path.endsWith('/imports')))
      expect(q.query.has('shop_id')).toBe(false);
    for (const row of rowsOf(r).filter((x) => String(x['kind']).endsWith('import')))
      expect([2001, 2002]).toContain(row['shop_id']);
    expect(r.text).toContain('other shops than shop_ids were left out');
  });
});

describe('list_offers delta is paged', () => {
  it('pages the delta in memory with one request per page', async () => {
    const t = await connect(undefined, undefined, { now: NOW });
    const args = { updated_from: '2026-11-20T00:00:00Z', limit: 1 };
    const first = await t.call('list_offers', args);
    expect(first.isError, first.text).toBe(false);
    const cursor = first.structured?.['nextCursor'] as string;
    expect(cursor).toBeTypeOf('string');
    const total = Number(first.structured?.['rowsMatched']);
    const seen = [rowsOf(first)[0]?.['offer_id']];
    let next: string | undefined = cursor;
    let pages = 1;
    while (next !== undefined) {
      const p = await t.call('list_offers', { ...args, cursor: next });
      expect(p.isError, p.text).toBe(false);
      seen.push(rowsOf(p)[0]?.['offer_id']);
      next = p.structured?.['nextCursor'] as string | undefined;
      pages++;
    }
    expect(pages).toBe(total);
    expect(new Set(seen).size).toBe(total);
    expect(t.fake.apiRequests).toHaveLength(pages);
    // A cursor of another question is refused.
    const other = await t.call('list_offers', { ...args, limit: 2, cursor });
    expect(other.isError).toBe(true);
  });
});

describe('report_what_changed offers count is not exact when the export was cut', () => {
  it('marks exact false and the part partial', async () => {
    const rows: string[] = ['offer-id;shop-id'];
    for (let i = 1; i <= 200_001; i++) rows.push(`${i};2001`);
    const fake = intercepting(new FakeMirakl(), (u) =>
      u.pathname.endsWith('/offers/export')
        ? new Response(rows.join('\n'), { status: 200, headers: { 'content-type': 'text/csv' } })
        : undefined,
    );
    const t = await connect(fake, undefined, { now: NOW });
    const r = await t.call('report_what_changed', { updated_from: FROM });
    expect(r.isError, r.text).toBe(false);
    expect(rowsOf(r, 'counts').find((c) => c['part'] === 'offers')?.['exact']).toBe(false);
    expect(status(r, 'offers')).toBe('partial');
  });
});

// Core's types are web-only: the host's time zone is set through its environment object.
const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;

describe('date-times without a zone are UTC on every host', () => {
  const saved = env['TZ'];
  afterEach(() => {
    if (saved === undefined) delete env['TZ'];
    else env['TZ'] = saved;
  });

  it('normalises only zone-less date-times', () => {
    expect(normaliseDateTime('2026-12-01T10:00')).toBe('2026-12-01T10:00Z');
    expect(normaliseDateTime('2026-12-01T10:00:30.5')).toBe('2026-12-01T10:00:30.5Z');
    expect(normaliseDateTime('2026-12-01')).toBe('2026-12-01');
    expect(normaliseDateTime('2026-12-01T10:00:00+02:00')).toBe('2026-12-01T10:00:00+02:00');
    expect(normaliseDateTime('2026-12-01T10:00:00Z')).toBe('2026-12-01T10:00:00Z');
  });

  it('sends a Z date-time upstream and checks the window the same in any time zone', async () => {
    const results: string[] = [];
    for (const tz of ['UTC', 'Asia/Kolkata', 'America/Los_Angeles']) {
      env['TZ'] = tz;
      const t = await connect(undefined, undefined, { now: NOW });
      // 7 days back minus ten minutes: valid in UTC; a host offset of hours would flip the answer.
      const r = await t.call('report_what_changed', { updated_from: '2026-12-01T12:10' });
      results.push(`${r.isError}`);
      const orders = t.fake.apiRequests.find((q) => q.path === '/orders');
      expect(orders?.query.get('start_update_date')).toBe('2026-12-01T12:10Z');
      const late = await t.call('report_what_changed', { updated_from: '2026-12-01T11:50' });
      results.push(`${late.isError}`);
    }
    expect(new Set(results)).toEqual(new Set(['false', 'true']));
    expect(results).toEqual(['false', 'true', 'false', 'true', 'false', 'true']);
  });
});

describe('shop_name resolves within a short allowlist', () => {
  it('reads the granted shops by id (one request), cached, and finds a shop by name', async () => {
    const fake = new FakeMirakl();
    const conn = operatorWith([2003]);
    const t = await connect(fake, [conn], { now: NOW });
    const r = await t.call('search_orders', { shop_name: 'quiet fern' });
    expect(r.isError, r.text).toBe(false);
    const shops = fake.apiRequests.filter((q) => q.path === '/shops');
    expect(shops).toHaveLength(1);
    expect(shops[0]?.query.get('shop_ids')).toBe('2003');
    const cost = CORE_TOOLS.find((d) => d.name === 'search_orders')?.cost ?? 0;
    expect(fake.apiRequests.length).toBeLessThanOrEqual(cost);
    // A shop of the marketplace outside the grant is not found.
    const other = await t.call('search_orders', { shop_name: 'Lumen Home Goods' });
    expect(other.isError).toBe(true);
    expect(other.text).toContain('MB_NOT_FOUND');
  });
});

describe('list_product_imports products: cursor refused before any request', () => {
  it('makes no request', async () => {
    const t = await connect();
    const r = await t.call('list_product_imports', { kind: 'products', cursor: 'AAAA' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('MB_CURSOR_INVALID');
    expect(t.fake.apiRequests).toHaveLength(0);
  });
});

describe('cursors are never trusted', () => {
  it('report_what_changed re-validates the window even with a hand-made cursor', async () => {
    const t = await connect(undefined, undefined, { now: NOW });
    const limit = 20;
    const binding = bindingHash({
      tool: 'report_what_changed',
      connection: 'default',
      updated_from: '2020-01-01',
      limit,
    });
    const r = await t.call('report_what_changed', {
      updated_from: '2020-01-01',
      cursor: encodeCursor(1, limit, binding),
    });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('7 days');
    expect(t.fake.apiRequests).toHaveLength(0);
  });

  it('clamps the page size a cursor carries', () => {
    const b = bindingHash({ tool: 't' });
    expect(decodeCursor(encodeCursor(5, 500, b), b).size).toBe(100);
    expect(decodeCursor(encodeCursor(5, 20, b), b).size).toBe(20);
  });
});

describe('path values', () => {
  it('buildUrl refuses . and .. as a path value', () => {
    for (const bad of ['.', '..']) {
      expect(() =>
        buildUrl(FAKE_API_BASE, PRICE_IMPORT_ERRORS, 'operator', { path: { import: bad } }),
      ).toThrow();
    }
    expect(
      buildUrl(FAKE_API_BASE, PRICE_IMPORT_ERRORS, 'operator', { path: { import: 'pri-1.2' } }),
    ).toContain('/pri-1.2/error_report');
  });

  it('import triage ignores an upstream price import id that is not an id', async () => {
    const fake = intercepting(new FakeMirakl(), (u) =>
      u.pathname.endsWith('/offers/pricing/imports')
        ? new Response(
            JSON.stringify({
              data: [
                {
                  import_id: '..',
                  status: 'FAILED',
                  shop_id: 2001,
                  date_created: '2026-12-07T10:00:00Z',
                  has_error_report: true,
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        : undefined,
    );
    const t = await connect(fake, undefined, { now: NOW });
    const r = await t.call('report_import_triage', { kind: 'prices', shop_id: 2002 });
    expect(r.isError, r.text).toBe(false);
    expect(fake.apiRequests.some((q) => q.path.includes('error_report'))).toBe(false);
  });
});

describe('customer data switch covers file names', () => {
  it('get_order hides document file names unless customer data is on', async () => {
    const off = await connect();
    const a = await off.call('get_order', { order_id: 'ORD-1001-A', include_documents: true });
    expect(a.text).not.toContain('invoice-ORD-1001-A.pdf');
    expect(a.text).toContain('MB_CUSTOMER_DATA=true');
    const on = await connect(undefined, [{ ...operatorWith(), customerData: true }]);
    const b = await on.call('get_order', { order_id: 'ORD-1001-A', include_documents: true });
    expect(b.text).toContain('invoice-ORD-1001-A.pdf');
  });
});
