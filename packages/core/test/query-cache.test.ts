// SPDX-License-Identifier: Apache-2.0
// The query cache (ADR-0025): what may be cached, who may read it, how long it lives, how big it gets and how a hit is
// reported.
import { describe, expect, it } from 'vitest';
import {
  CORE_TOOLS,
  callMirakl,
  createBudget,
  createCallCache,
  definedOperations,
  defineOperation,
  makeConnection,
  operations,
  QueryCache,
  Secret,
  type SharedCacheTier,
  systemClock,
  type ToolContext,
  TtlCache,
} from '../src/index.ts';
import { completeShop } from '../src/prompt-completion.ts';
import { shopNamesCacheKeys } from '../src/tools/shops/resolve-shop.ts';
import {
  FAKE_API_BASE,
  FAKE_OPERATOR_KEY,
  FakeMirakl,
  operatorConnection,
  SHOPS,
  sellerConnection,
  testContext,
} from './harness/index.ts';

const clockAt = () => {
  let t = 1_800_000_000_000;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
};

/** A host with the cache on: `call()` is a new tool call of the same process. */
function host(options: { fetch?: FakeMirakl['fetch']; shared?: SharedCacheTier; fake?: FakeMirakl } = {}) {
  const fake = options.fake ?? new FakeMirakl();
  const clock = clockAt();
  const cache = new QueryCache({
    clock,
    ...(options.shared === undefined ? {} : { shared: options.shared }),
  });
  const base = testContext({ fetch: options.fetch ?? fake.fetch, grantedTools: ['list_shops'] });
  const services = { ...base.services, queryCache: cache };
  const call = (over: Partial<ToolContext> = {}): ToolContext => ({
    ...base,
    clock,
    services,
    budget: createBudget(base.limits.callBudget),
    cacheUse: createCallCache(),
    ...over,
  });
  return { fake, clock, cache, call };
}

const run = async (name: string, args: Record<string, unknown>, ctx: ToolContext) => {
  const tool = CORE_TOOLS.find((t) => t.name === name);
  if (tool === undefined) throw new Error(name);
  const out = await tool.handler(tool.inputSchema.parse(args) as never, ctx);
  return { out, meta: out.meta?.['mirakl-bridge/result'] as Record<string, unknown> };
};

const memoryTier = () => {
  const store = new Map<string, string>();
  const tier: SharedCacheTier = {
    maxCallsPerToolCall: 10,
    get: async (k) => store.get(k),
    put: async (k, v) => void store.set(k, v),
  };
  return { store, tier };
};

describe('what may be cached', () => {
  it('is exactly the declared reference, catalog and shop-list reads', () => {
    const cached = definedOperations()
      .filter((o) => o.cache !== undefined)
      .map((o) => o.code)
      .sort();
    expect(cached).toEqual(
      ['AF01', 'CH11', 'H11', 'L01', 'OF61', 'PM11', 'RE01', 'S20', 'SH12', 'SH21', 'VL11'].sort(),
    );
    expect(operations.SHOPS.cache?.shared).toBe(false);
  });

  it('refuses a cache declaration on a write, a text answer or a lifetime over 10 minutes', () => {
    const op = { code: 'ZZ99', path: '/x', roles: ['operator' as const], params: {} };
    const policy = { ttlMs: 1_000, shared: false, list: 'x' };
    expect(() => defineOperation({ ...op, method: 'GET', response: 'text', cache: policy })).toThrow(
      /cached/,
    );
    expect(() =>
      defineOperation({ ...op, method: 'GET', cache: { ttlMs: 11 * 60_000, shared: false, list: 'x' } }),
    ).toThrow(/lifetime/);
  });

  it('never caches anything else', async () => {
    const { fake, cache, call } = host();
    const ctx = call();
    const conn = ctx.connections.get('default');
    await callMirakl(ctx, conn, operations.ORDERS);
    await callMirakl(ctx, conn, operations.ORDERS);
    await callMirakl(ctx, ctx.connections.get('seller'), operations.ACCOUNT);
    expect(fake.apiRequests).toHaveLength(3);
    expect(cache.size).toBe(0);
  });
});

describe('hits', () => {
  it('spend no budget, make no request and are reported with their age', async () => {
    const { fake, clock, call } = host();
    const first = await run('list_reference_data', { kind: 'reasons' }, call());
    expect(first.meta['cache']).toBeUndefined();
    expect(first.meta['cached']).toBe(false);
    clock.advance(42_000);
    const ctx = call();
    const second = await run('list_reference_data', { kind: 'reasons' }, ctx);
    expect(fake.apiRequests).toHaveLength(1);
    expect(ctx.budget.used).toBe(0);
    expect(second.meta['cache']).toEqual({ hits: 1, ageSeconds: 42 });
    expect(second.meta['cached']).toBe(true);
    expect(second.meta['upstreamRequests']).toBe(0);
    expect(second.out.text).toContain('read from Mirakl 42 s ago');
  });

  it('do not pass the limiter or the shared gate', async () => {
    const { call } = host();
    await run('list_hierarchies', {}, call());
    const ctx = call();
    const closed: ToolContext = {
      ...ctx,
      services: {
        ...ctx.services,
        limiters: {
          for: () => {
            throw new Error('limiter used');
          },
        },
        upstreamGate: {
          enter: () => {
            throw new Error('gate used');
          },
          backoff: async () => {},
        },
      },
    };
    await expect(run('list_hierarchies', {}, closed)).resolves.toBeDefined();
  });

  it('answer the same as a fresh read, for every cached tool', async () => {
    const off = testContext({ fetch: new FakeMirakl().fetch, grantedTools: ['list_shops'] });
    const { call } = host();
    const calls: [string, Record<string, unknown>][] = [
      ['list_hierarchies', {}],
      ['list_product_attributes', {}],
      ['list_value_lists', {}],
      ['list_reference_data', { kind: 'carriers' }],
      ['list_shops', {}],
      ['get_shop', { shop_id: 2001 }],
      ['get_shop', { shop_name: (SHOPS[0] as { shop_name: string }).shop_name }],
    ];
    const strip = (o: unknown) => {
      const { notes: _notes, ...rest } = (o ?? {}) as Record<string, unknown>;
      return rest;
    };
    for (const [name, args] of calls) {
      const fresh = await run(name, args, { ...off, budget: createBudget(20) });
      await run(name, args, call());
      const cached = await run(name, args, call());
      expect(strip(cached.out.structured), name).toEqual(strip(fresh.out.structured));
      expect(cached.meta['cache'], name).toBeDefined();
    }
  });

  it('give each reader its own copy', async () => {
    const { call } = host();
    const read = () => {
      const ctx = call();
      return callMirakl<{ reasons: { code: string }[] }>(ctx, ctx.connections.get(), operations.REASONS);
    };
    const first = (await read()).data;
    const code = first.reasons[0]?.code;
    (first.reasons[0] as { code: string }).code = 'CHANGED';
    const second = (await read()).data;
    expect(second.reasons[0]?.code).toBe(code);
    second.reasons.length = 0;
    expect((await read()).data.reasons.length).toBeGreaterThan(0);
  });

  it('are made once for identical reads inside one call, never across calls', async () => {
    const slow = new FakeMirakl();
    const { call } = host({
      fake: slow,
      fetch: async (url, init) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return slow.fetch(url, init);
      },
    });
    const fake = slow;
    const ctx = call();
    const conn = ctx.connections.get();
    await Promise.all([1, 2, 3].map(() => callMirakl(ctx, conn, operations.LOCALES)));
    expect(fake.apiRequests).toHaveLength(1);
    // Two calls at the same moment each ask: nothing in flight is shared between them (L-201).
    await Promise.all([1, 2].map(() => callMirakl(call(), conn, operations.CARRIERS)));
    expect(fake.apiRequests).toHaveLength(3);
  });

  it('expire after the lifetime of the operation', async () => {
    const { fake, clock, call } = host();
    for (const [op, ttl] of [
      [operations.SHOPS, 2],
      [operations.HIERARCHIES, 5],
      [operations.REASONS, 10],
    ] as const) {
      const before = fake.apiRequests.length;
      const read = () => callMirakl(call(), operatorConnection(), op);
      await read();
      clock.advance(ttl * 60_000 - 1);
      await read();
      expect(fake.apiRequests.length - before, op.code).toBe(1);
      clock.advance(1);
      await read();
      expect(fake.apiRequests.length - before, op.code).toBe(2);
    }
  });
});

describe('isolation', () => {
  const connectionWith = (secret: string, extra: Record<string, unknown> = {}) =>
    makeConnection({
      name: 'default',
      apiBase: FAKE_API_BASE,
      role: 'operator',
      auth: { kind: 'bearer', secret: new Secret(secret) },
      ...extra,
    });

  it('files answers by credential, secret, instance, test endpoint, role and full query', async () => {
    const seen: string[] = [];
    const fake = new FakeMirakl();
    const fetch: FakeMirakl['fetch'] = (url, init) => {
      seen.push(url);
      // Every variant is answered, whatever host or key it names.
      return fake.fetch(`${FAKE_API_BASE}/hierarchies`, {
        ...init,
        headers: { authorization: `Bearer ${FAKE_OPERATOR_KEY}` },
      });
    };
    const { call } = host({ fetch });
    const a = connectionWith('secret-a');
    const variants = [
      a,
      { ...a, credentialId: 'connection:other' },
      connectionWith('secret-rotated'),
      connectionWith('secret-a', { apiBase: 'https://bay-market.mirakl.net/api' }),
      connectionWith('secret-a', { locale: 'fr_FR' }),
      { ...sellerConnection('default'), credentialId: a.credentialId },
      { ...sellerConnection('default'), credentialId: a.credentialId, shopId: 2002 },
    ];
    const read = (conn: typeof a, ctx = call()) => callMirakl(ctx, conn, operations.HIERARCHIES);
    for (const conn of variants) await read(conn);
    expect(seen).toHaveLength(variants.length);
    for (const conn of variants) await read(conn);
    expect(seen).toHaveLength(variants.length);
    await read(a, call({ endpointOverride: 'http://127.0.0.1:9' }));
    await callMirakl(call(), a, operations.HIERARCHIES, { query: { max_level: 1 } });
    expect(seen).toHaveLength(variants.length + 2);
  });

  it('drops the cache of a credential Mirakl refuses, in memory and in the shared tier', async () => {
    let status = 200;
    const fake = new FakeMirakl();
    const { tier } = memoryTier();
    const h = host({
      shared: tier,
      fetch: async (url, init) => (status === 200 ? fake.fetch(url, init) : new Response('', { status })),
    });
    const conn = operatorConnection();
    const read = (op = operations.REASONS) => callMirakl(h.call(), conn, op);
    for (const refused of [401, 403]) {
      h.clock.advance(1);
      await read();
      status = refused;
      h.clock.advance(1);
      // 401 on any read drops everything; 403 drops the answers of the refused operation.
      await expect(
        refused === 401
          ? read(operations.ORDERS)
          : callMirakl(h.call(), conn, operations.REASONS, {}, { fresh: true }),
      ).rejects.toMatchObject({ code: refused === 401 ? 'MB_UPSTREAM_AUTH' : 'MB_UPSTREAM_FORBIDDEN' });
      await expect(read()).rejects.toBeDefined();
      status = 200;
      h.clock.advance(1);
    }
  });

  it('never stores an error or an empty answer', async () => {
    let body: Response | undefined;
    const fake = new FakeMirakl();
    const h = host({ fetch: async (url, init) => body ?? fake.fetch(url, init) });
    const read = () => callMirakl(h.call(), operatorConnection(), operations.REASONS);
    body = new Response('', { status: 500 });
    await expect(read()).rejects.toBeDefined();
    body = new Response(null, { status: 200 });
    await read();
    body = new Response('{"reasons":[]}', { status: 203, headers: { 'content-type': 'application/json' } });
    await read();
    expect(h.cache.size).toBe(0);
  });

  it('never stores an answer without the list it should hold, shop lists included', async () => {
    for (const text of ['', '{}', '[]', '{"message":"later"}', '{"shops":null,"reasons":"x"}']) {
      let requests = 0;
      const h = host({
        fetch: async () => {
          requests++;
          return new Response(text, { status: 200, headers: { 'content-type': 'application/json' } });
        },
      });
      for (const op of [operations.SHOPS, operations.REASONS]) {
        const first = await callMirakl(h.call(), operatorConnection(), op);
        expect(first.data, text).toEqual(text === '' ? null : JSON.parse(text));
        await callMirakl(h.call(), operatorConnection(), op);
      }
      expect([requests, h.cache.size], text).toEqual([4, 0]);
    }
  });

  it('drops the shop names resolved with a refused credential', async () => {
    for (const status of [401, 403]) {
      let refuse = false;
      const fake = new FakeMirakl();
      const h = host({
        fetch: async (url, init) => (refuse ? new Response('', { status }) : fake.fetch(url, init)),
      });
      const name = (SHOPS[0] as { shop_name: string }).shop_name;
      await run('get_shop', { shop_name: name }, h.call());
      const { metadataCache } = h.call().services;
      const [own] = (await shopNamesCacheKeys(operatorConnection())) as [string];
      const keys = [own, `${own}|granted`];
      metadataCache.set(keys[1] as string, { shops: [], truncated: false });
      metadataCache.set('shop-names|connection:default-two', { shops: [], truncated: false });
      expect(metadataCache.get(keys[0] as string)).toBeDefined();
      refuse = true;
      await expect(
        callMirakl(h.call(), operatorConnection(), operations.SHOPS, { query: { max: 1 } }),
      ).rejects.toBeDefined();
      for (const key of keys) expect(metadataCache.get(key), `${status} ${key}`).toBeUndefined();
      expect(metadataCache.get('shop-names|connection:default-two')).toBeDefined();
    }
  });

  it('keeps a shop name list no longer than 10 minutes after Mirakl gave its oldest page', async () => {
    const h = host();
    const clockedCache = new TtlCache<unknown>({ max: 10, ttlMs: 10 * 60_000, clock: h.clock });
    const call = () => {
      const ctx = h.call();
      return { ...ctx, services: { ...ctx.services, metadataCache: clockedCache } };
    };
    const name = (SHOPS[0] as { shop_name: string }).shop_name;
    await run('list_shops', {}, call());
    await callMirakl(call(), operatorConnection(), operations.SHOPS, {
      query: { paginate: true, max: 100, offset: 0 },
    });
    h.clock.advance(90_000);
    await run('get_shop', { shop_name: name }, call());
    h.clock.advance(10 * 60_000 - 90_000);
    const [key] = (await shopNamesCacheKeys(operatorConnection())) as [string];
    expect(clockedCache.get(key)).toBeUndefined();
  });

  it('answers a replaced key nothing from the shop names read with the old one', async () => {
    const h = host();
    const name = (SHOPS[0] as { shop_name: string }).shop_name;
    await run('get_shop', { shop_name: name }, h.call());
    const old = operatorConnection();
    const replaced = makeConnection({
      name: old.name,
      apiBase: old.apiBase,
      role: old.role,
      auth: { kind: 'bearer', secret: new Secret('another-invented-key') },
    });
    expect(replaced.credentialId).toBe(old.credentialId);
    const asReplaced = h.call({
      connections: testContext({ fetch: h.fake.fetch, connections: [replaced] }).connections,
    });
    expect(await completeShop(h.call(), '', undefined)).not.toEqual([]);
    expect(await completeShop(asReplaced, '', undefined)).toEqual([]);
  });

  it('keeps no bank, billing or contact details of a shop', async () => {
    const { call } = host();
    const read = () => callMirakl(call(), operatorConnection(), operations.SHOPS);
    for (const answer of [await read(), await read()]) {
      const text = JSON.stringify(answer.data);
      expect(text).toContain('shop_name');
      for (const private_ of ['payment_details', 'billing_information', 'contact_informations', 'XX00HARBOR'])
        expect(text).not.toContain(private_);
    }
  });

  it('is not used by a call without cache state, nor by the whoami check', async () => {
    const { fake, cache, call } = host();
    const { cacheUse: _cacheUse, ...bare } = call();
    await callMirakl(bare, operatorConnection(), operations.REASONS);
    expect(cache.size).toBe(0);
    await run('list_shops', {}, call());
    const before = fake.apiRequests.length;
    await run('whoami', {}, call());
    await run('whoami', {}, call());
    expect(fake.apiRequests.length - before).toBe(4);
  });
});

describe('bounds', () => {
  const policy = { ttlMs: 60_000, shared: false };
  const key = (n: number) => ({ credentialId: 'c', operationCode: 'H11', digest: String(n) });

  it('evicts the least recently used entry over the entry or byte cap, and keeps no oversized one', async () => {
    const cache = new QueryCache({ clock: systemClock, maxEntries: 3, maxBytes: 30, maxEntryBytes: 20 });
    const call = createCallCache();
    for (const n of [1, 2, 3]) await cache.set(key(n), '"12345678"', policy, call);
    expect([cache.size, cache.bytes]).toEqual([3, 30]);
    await cache.get(key(1), policy, call);
    await cache.set(key(4), '"12345678"', policy, call);
    expect(await cache.get(key(2), policy, call)).toBeUndefined();
    expect(await cache.get(key(1), policy, call)).toBeDefined();
    await cache.set(key(5), `"${'x'.repeat(19)}"`, policy, call);
    expect(await cache.get(key(5), policy, call)).toBeUndefined();
    // Multi-byte text counts as bytes, not characters.
    await cache.set(key(6), `"${'é'.repeat(8)}"`, policy, call);
    expect(cache.bytes).toBeLessThanOrEqual(30);
  });

  it('TtlCache counts bytes through overwrite, expiry and delete', () => {
    const clock = clockAt();
    const c = new TtlCache<string>({ max: 9, maxBytes: 9, sizeOf: (s) => s.length, ttlMs: 10, clock });
    c.set('a|1', 'xxx');
    c.set('a|1', 'xx');
    c.set('a|2', 'xxx');
    c.set('b|1', 'x');
    expect(c.bytes).toBe(6);
    c.deletePrefix('a|');
    expect([c.size, c.bytes]).toEqual([1, 1]);
    clock.advance(10);
    expect(c.get('b|1')).toBeUndefined();
    expect(c.bytes).toBe(0);
  });
});

describe('the shared tier', () => {
  it('serves another process, keeps the age, and names nothing in its keys', async () => {
    const { store, tier } = memoryTier();
    const a = host({ shared: tier });
    const b = host({ shared: tier });
    await run('list_hierarchies', {}, a.call());
    b.clock.advance(30_000);
    const second = await run('list_hierarchies', {}, b.call());
    expect(b.fake.apiRequests).toHaveLength(0);
    expect(second.meta['cache']).toEqual({ hits: 1, ageSeconds: 30 });
    for (const k of store.keys()) expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify([...store])).not.toContain(FAKE_OPERATOR_KEY);
    b.clock.advance(5 * 60_000);
    await run('list_hierarchies', {}, b.call());
    expect(b.fake.apiRequests).toHaveLength(1);
  });

  it('is not used by a pass-through connection', async () => {
    const { store, tier } = memoryTier();
    const h = host({ shared: tier });
    const own = { ...operatorConnection(), passThrough: true };
    const read = () => callMirakl(h.call(), own, operations.HIERARCHIES);
    await read();
    await read();
    expect(store.size).toBe(0);
    expect(h.fake.apiRequests).toHaveLength(1);
  });

  it('never holds shops, stays within the calls a tool call may make, and may fail', async () => {
    const { store, tier } = memoryTier();
    let used = 0;
    const counted: SharedCacheTier = {
      maxCallsPerToolCall: 3,
      get: async (k) => {
        used++;
        return tier.get(k);
      },
      put: async (k, v, ttl) => {
        used++;
        await tier.put(k, v, ttl);
      },
    };
    const h = host({ shared: counted });
    const ctx = h.call();
    const conn = operatorConnection();
    await callMirakl(ctx, conn, operations.SHOPS);
    expect(used).toBe(0);
    for (const op of [operations.REASONS, operations.CARRIERS, operations.LOCALES])
      await callMirakl(ctx, conn, op);
    expect(used).toBe(3);
    expect(store.size).toBe(1);
    const broken = host({
      shared: {
        maxCallsPerToolCall: 3,
        get: async () => {
          throw new Error('down');
        },
        put: async () => {
          throw new Error('down');
        },
      },
    });
    await expect(callMirakl(broken.call(), conn, operations.REASONS)).resolves.toBeDefined();
  });
});
