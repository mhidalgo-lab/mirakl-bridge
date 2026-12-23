// SPDX-License-Identifier: Apache-2.0
// The REST client, the operation catalogue, connections and OAuth client credentials.
import { describe, expect, it } from 'vitest';
import {
  apiBaseProblems,
  buildUrl,
  callMirakl,
  connectionProblems,
  DEFAULT_TOKEN_URL,
  definedOperations,
  defineOperation,
  isMbError,
  MbError,
  makeConnection,
  noRedirects,
  normaliseApiBase,
  operations,
  Secret,
  sanitizeErrorBody,
  systemClock,
  TtlCache,
  tokenUrlProblems,
} from '../src/index.ts';
import {
  FAKE_API_BASE,
  FakeMirakl,
  oauthConnection,
  operatorConnection,
  sellerConnection,
  testContext,
} from './harness/index.ts';

const noWait = { sleep: async () => {}, jitter: () => 0 };

describe('operations', () => {
  it('every operation is a GET or a listed write, with a Mirakl-style code', () => {
    const ops = definedOperations();
    expect(ops.length).toBeGreaterThan(20);
    for (const op of ops) {
      // Only the write operations of ADR-0024 are not GET.
      if (op.method !== 'GET')
        expect(['OR21', 'OR23', 'OR24', 'M12', 'OR62', 'OR63', 'OF24'], op.code).toContain(op.code);
      expect(op.code).toMatch(/^[A-Z]{1,3}[0-9]{2}$/);
    }
  });

  it('refuses writes and malformed definitions', () => {
    expect(() =>
      defineOperation({
        code: 'OR21',
        method: 'PUT' as 'GET',
        path: '/orders/x',
        roles: ['seller'],
        params: {},
      }),
    ).toThrow();
    expect(() =>
      defineOperation({ code: 'nope', method: 'GET', path: '/x', roles: ['seller'], params: {} }),
    ).toThrow();
  });
});

describe('buildUrl', () => {
  it('joins lists and repeats multi parameters', () => {
    const url = new URL(
      buildUrl(FAKE_API_BASE, operations.SHIPMENTS, 'operator', {
        query: { order_id: ['A-1', 'B-1'], limit: 5 },
      }),
    );
    expect(url.searchParams.getAll('order_id')).toEqual(['A-1', 'B-1']);
    const orders = new URL(
      buildUrl(FAKE_API_BASE, operations.ORDERS, 'operator', { query: { order_ids: ['A-1', 'B-1'] } }),
    );
    expect(orders.searchParams.get('order_ids')).toBe('A-1,B-1');
  });

  it('refuses values that would change the request', () => {
    const bad = [
      () => buildUrl(FAKE_API_BASE, operations.ORDERS, 'operator', { query: { order_ids: ['A,B'] } }),
      () => buildUrl(FAKE_API_BASE, operations.OFFER, 'operator', { path: { offer: '../shops' } }),
      () => buildUrl(FAKE_API_BASE, operations.ORDERS, 'operator', { query: { start_date: 'yesterday' } }),
      () => buildUrl(FAKE_API_BASE, operations.SHOPS, 'seller', {}),
      () => buildUrl(FAKE_API_BASE, operations.ORDERS, 'seller', { query: { commercial_ids: ['X'] } }),
    ];
    for (const f of bad) expect(f).toThrow(MbError);
  });
});

describe('callMirakl', () => {
  it('retries 503 and honours Retry-After within the budget', async () => {
    const fake = new FakeMirakl({ failFirst: 2, retryAfter: '0' });
    const ctx = testContext({ fetch: fake.fetch });
    const r = await callMirakl(ctx, operatorConnection(), operations.VERSION, {}, noWait);
    expect(r.attempts).toBe(3);
    expect(ctx.budget.used).toBe(3);
  });

  it('maps statuses to error codes', async () => {
    const cases: Array<[number, string]> = [
      [400, 'MB_UPSTREAM_REJECTED'],
      [401, 'MB_UPSTREAM_AUTH'],
      [403, 'MB_UPSTREAM_FORBIDDEN'],
      [404, 'MB_NOT_FOUND'],
      [500, 'MB_UPSTREAM_ERROR'],
    ];
    for (const [status, code] of cases) {
      const ctx = testContext({ fetch: new FakeMirakl({ status }).fetch });
      const e = await callMirakl(ctx, operatorConnection(), operations.SHOPS, {}, noWait).catch(
        (x: unknown) => x,
      );
      expect(isMbError(e) && e.code, String(status)).toBe(code);
    }
  });

  it('does not follow redirects', async () => {
    const ctx = testContext({
      fetch: async () =>
        new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }),
    });
    const e = await callMirakl(ctx, operatorConnection(), operations.SHOPS, {}, noWait).catch(
      (x: unknown) => x,
    );
    expect(isMbError(e)).toBe(true);
  });

  it('never lets a request follow a redirect, whatever the caller asked for', async () => {
    const modes: (RequestRedirect | undefined)[] = [];
    const wrapped = noRedirects(async (_url, init) => {
      modes.push(init.redirect);
      return new Response();
    });
    await wrapped('https://harbor-lane.mirakl.net/api/shops', {});
    await wrapped('https://harbor-lane.mirakl.net/api/shops', { redirect: 'follow' });
    await wrapped('https://harbor-lane.mirakl.net/api/shops', { redirect: 'error' });
    expect(modes).toEqual(['manual', 'manual', 'error']);
    // And the fetch of every Mirakl call is wrapped this way.
    const seen: (RequestRedirect | undefined)[] = [];
    const ctx = testContext({
      fetch: async (_url, init) => {
        seen.push(init.redirect);
        return new Response('{"shops":[]}', { headers: { 'content-type': 'application/json' } });
      },
    });
    await callMirakl(ctx, operatorConnection(), operations.SHOPS, {}, noWait);
    expect(seen).toEqual(['manual']);
  });

  it('adds the configured shop and locale', async () => {
    const fake = new FakeMirakl();
    const conn = { ...sellerConnection(), shopId: 2001, locale: 'en_US' };
    const ctx = testContext({ fetch: fake.fetch, connections: [conn] });
    await callMirakl(ctx, conn, operations.ORDERS, {}, noWait);
    expect(fake.apiRequests[0]?.query.get('shop_id')).toBe('2001');
    expect(fake.apiRequests[0]?.query.get('locale')).toBe('en_US');
  });

  it('keeps upstream error text short and redacted', () => {
    const msgs = sanitizeErrorBody({
      message: 'x'.repeat(2000),
      errors: [{ code: 'E1', field: 'shop_id', message: 'bad' }],
    });
    expect(msgs[0]?.message.length).toBeLessThanOrEqual(500);
    expect(msgs).toHaveLength(2);
  });
});

describe('oauth2 client credentials', () => {
  it('exchanges once and reuses the token', async () => {
    const fake = new FakeMirakl();
    const tokenCache = new TtlCache<string>({ max: 10, ttlMs: 3_600_000, clock: systemClock });
    const conn = oauthConnection();
    for (let i = 0; i < 2; i++) {
      const ctx = testContext({ fetch: fake.fetch, connections: [conn], tokenCache });
      await callMirakl(ctx, conn, operations.SHOPS, {}, noWait);
    }
    expect(fake.tokenExchanges).toBe(1);
    const tokenRequest = fake.requests.find((r) => r.method === 'POST');
    expect(tokenRequest?.body).toContain('grant_type=client_credentials');
    expect(
      fake.apiRequests.every((r) => r.headers['authorization'] === 'Bearer access-token-1a2b3c4d5e6f7a8b'),
    ).toBe(true);
  });

  it('reports refused client credentials without the secret', async () => {
    const fake = new FakeMirakl();
    const conn = oauthConnection('oauth', 'wrong-secret-value-123');
    const ctx = testContext({ fetch: fake.fetch, connections: [conn] });
    const e = await callMirakl(ctx, conn, operations.SHOPS, {}, noWait).catch((x: unknown) => x);
    expect(isMbError(e) && e.code).toBe('MB_UPSTREAM_AUTH');
    expect(JSON.stringify(e)).not.toContain('wrong-secret-value-123');
    expect(fake.apiRequests).toHaveLength(0);
  });
});

describe('configuration rules', () => {
  it('normalises and checks instance addresses', () => {
    expect(normaliseApiBase('https://harbor-lane.mirakl.net')).toBe('https://harbor-lane.mirakl.net/api');
    expect(normaliseApiBase('https://harbor-lane.mirakl.net/api/')).toBe(
      'https://harbor-lane.mirakl.net/api',
    );
    expect(apiBaseProblems('http://harbor-lane.mirakl.net/api')).not.toEqual([]);
    expect(apiBaseProblems('https://user:pw@harbor-lane.mirakl.net/api')).not.toEqual([]);
    expect(apiBaseProblems('https://marketplace.example.com/api')).toEqual([]);
  });

  it('only accepts Mirakl token endpoints', () => {
    expect(tokenUrlProblems('https://auth.mirakl.net/oauth/token')).toEqual([]);
    expect(tokenUrlProblems('https://auth.example.com/oauth/token')).not.toEqual([]);
  });

  it('checks connections', () => {
    const base = {
      name: 'x',
      apiBase: FAKE_API_BASE,
      role: 'seller' as const,
      auth: { kind: 'api-key' as const, secret: new Secret('k') },
    };
    expect(connectionProblems(base)).toEqual([]);
    expect(connectionProblems({ ...base, name: 'Bad Name' })).not.toEqual([]);
    expect(
      connectionProblems({
        ...base,
        auth: {
          kind: 'oauth2',
          clientId: 'c',
          clientSecret: new Secret('s'),
          tokenUrl: 'https://auth.mirakl.net/oauth/token',
        },
      }),
    ).not.toEqual([]);
    expect(connectionProblems({ ...base, role: 'operator', shopId: 1 })).not.toEqual([]);
  });
});

describe('OAuth client id validation', () => {
  const build = (clientId: string) => () =>
    makeConnection({
      name: 't',
      apiBase: 'https://harbor-lane.mirakl.net',
      role: 'operator',
      auth: { kind: 'oauth2', clientId, clientSecret: new Secret('s'), tokenUrl: DEFAULT_TOKEN_URL },
    });

  it('names the kind of character that is wrong without repeating the id', () => {
    expect(build('abc def')).toThrow(/contains spaces/);
    expect(build('\u001b[200~abc')).toThrow(/control characters/);
    expect(build('"abc"')).toThrow(/quotes/);
    expect(build('abc+def')).toThrow(/contains "\+"/);
    expect(build('abc def')).not.toThrow(/abc/);
  });
});
