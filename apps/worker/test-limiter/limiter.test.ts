// SPDX-License-Identifier: Apache-2.0
// The exact limiter (P3-11) on real Durable Objects under workerd: the gate's store contract, one object per
// credential, no gate state in D1, the concurrency cap, and fail-closed behaviour.

import { env } from 'cloudflare:workers';
import type { GateStore } from '@mirakl-bridge/core';
import { meteredD1 } from '@mirakl-bridge/storage-d1';
import { beforeAll, describe, expect, it } from 'vitest';
import { FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { bootRuntime } from '../src/boot.ts';
import type { WorkerEnv } from '../src/env.ts';
import { durableGateStore, isLimiterNamespace, type LimiterNamespace } from '../src/limiter.ts';
import { D1_COST } from '../src/plans.ts';
import { mcpRequest, rpcResult, type SeededWorld, seedWorld } from '../test/world.ts';

const namespace = (env as unknown as { LIMITER: LimiterNamespace }).LIMITER;
const T0 = 1_000_000;

describe('the binding', () => {
  it('is a Durable Object namespace', () => {
    expect(isLimiterNamespace(namespace)).toBe(true);
    expect(isLimiterNamespace(undefined)).toBe(false);
    expect(isLimiterNamespace({})).toBe(false);
  });

  it('refuses to serve a key without a credential id', () => {
    const store = durableGateStore(namespace);
    expect(() => store.acquire('cc:crd_1', 1, 1000, T0)).toThrow(/credential id is required/);
    expect(() => store.forCredential?.('')).toThrow();
  });
});

describe('the gate store on Durable Objects', () => {
  const root = durableGateStore(namespace);
  const store = new Proxy({} as ReturnType<typeof root.forCredential & (() => never)>, {
    get:
      (_t, method: string) =>
      (key: string, ...args: unknown[]) => {
        const credential = /^[a-z]+:([^:]+)/.exec(key)?.[1] ?? '';
        const scoped = root.forCredential?.(credential) as unknown as Record<
          string,
          (...a: unknown[]) => unknown
        >;
        return scoped[method]?.(key, ...args);
      },
  }) as unknown as GateStore;

  it('counts a fixed window, restarts it and keeps keys apart', async () => {
    const r = [];
    for (let n = 0; n < 4; n++) r.push(await store.hit('op:crd_w:A', 3, 1000, T0 + n));
    expect(r.map((x) => x.allowed)).toEqual([true, true, true, false]);
    expect(r[3]).toMatchObject({ count: 3, resetAt: T0 + 1000 });
    expect((await store.hit('op:crd_w:B', 3, 1000, T0)).count).toBe(1);
    expect(await store.hit('op:crd_w:A', 3, 1000, T0 + 1000)).toMatchObject({ allowed: true, count: 1 });
  });

  it('is exact under a burst', async () => {
    const res = await Promise.all(
      Array.from({ length: 30 }, () => store.hit('op:crd_burst:A', 7, 60_000, T0)),
    );
    expect(res.filter((x) => x.allowed)).toHaveLength(7);
  });

  it('holds at most max leases, frees them and expires crashed holders', async () => {
    const a = await store.acquire('cc:crd_l', 2, 1000, T0);
    const b = await store.acquire('cc:crd_l', 2, 1000, T0 + 1);
    expect([a.acquired, b.acquired]).toEqual([true, true]);
    expect(await store.acquire('cc:crd_l', 2, 1000, T0 + 2)).toEqual({ acquired: false, held: 2 });
    await store.release('cc:crd_l', a.leaseId as string);
    expect(await store.acquire('cc:crd_l', 2, 1000, T0 + 3)).toMatchObject({ acquired: true, held: 2 });
    expect(await store.acquire('cc:crd_l', 2, 1000, T0 + 5000)).toMatchObject({ acquired: true, held: 1 });
  });

  it('gives two pass-through credential ids (which contain colons) two objects', async () => {
    const a = root.forCredential?.('pt:wsp_1:usr_a') as GateStore;
    const b = root.forCredential?.('pt:wsp_1:usr_b') as GateStore;
    await a.acquire('cc:pt:wsp_1:usr_a', 1, 60_000, T0);
    expect((await a.acquire('cc:pt:wsp_1:usr_a', 1, 60_000, T0)).acquired).toBe(false);
    expect((await b.acquire('cc:pt:wsp_1:usr_b', 1, 60_000, T0)).acquired).toBe(true);
    // The same key in the other person's object is untouched, proving the objects are separate.
    expect((await b.acquire('cc:pt:wsp_1:usr_a', 1, 60_000, T0)).acquired).toBe(true);
  });

  it('is one object per credential: another credential has its own leases and pause', async () => {
    await store.acquire('cc:crd_x', 1, 60_000, T0);
    expect((await store.acquire('cc:crd_x', 1, 60_000, T0)).acquired).toBe(false);
    expect((await store.acquire('cc:crd_y', 1, 60_000, T0)).acquired).toBe(true);
    await store.setBackoff('bo:crd_x', T0 + 5000);
    await store.setBackoff('bo:crd_x', T0 + 1000); // never moves earlier
    expect(await store.backoffUntil('bo:crd_x', T0)).toBe(T0 + 5000);
    expect(await store.backoffUntil('bo:crd_y', T0)).toBeUndefined();
    expect(await store.backoffUntil('bo:crd_x', T0 + 5000)).toBeUndefined();
  });
});

describe('through the Worker', () => {
  let world: SeededWorld;
  const meter = meteredD1();
  const fake = new FakeMirakl();
  let inFlight = 0;
  let peak = 0;
  const slowFetch = async (url: string, init?: RequestInit) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    try {
      await new Promise((r) => setTimeout(r, 150));
      return await fake.fetch(url, init);
    } finally {
      inFlight--;
    }
  };

  beforeAll(async () => {
    world = await seedWorld();
  });

  const call = async (runtime: { app: { fetch(r: Request): Response | Promise<Response> } }, id: number) =>
    rpcResult(
      await runtime.app.fetch(
        mcpRequest(
          world,
          { method: 'tools/call', params: { name: 'search_orders', arguments: { limit: 1 } } },
          id,
        ),
      ),
    );

  it('keeps the gate state out of D1: a tool call costs only the fixed D1 queries', async () => {
    const runtime = await bootRuntime(env as unknown as WorkerEnv, {
      fetch: fake.fetch,
      onUsage: meter.onUsage,
    });
    await call(runtime, 1); // the first call of a token also records its use
    meter.take();
    const msg = await call(runtime, 2);
    expect((msg.result as { isError?: boolean }).isError).not.toBe(true);
    const usage = meter.take();
    console.error(`D1 per call with the exact limiter, 1 upstream request: ${JSON.stringify(usage)}`);
    expect(usage.calls).toBe(D1_COST.fixed);
    const db = (env as unknown as WorkerEnv).DB as unknown as {
      prepare(s: string): { first(): Promise<{ n: number } | null> };
    };
    for (const table of ['limit_leases', 'limit_backoff']) {
      const row = await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first();
      expect(Number(row?.n), table).toBe(0);
    }
    const windows = await db
      .prepare("SELECT COUNT(*) AS n FROM limit_windows WHERE key LIKE 'op:%' OR key LIKE 'uc:%'")
      .first();
    expect(Number(windows?.n)).toBe(0);
  });

  it('keeps the per-credential concurrency cap exactly', async () => {
    const runtime = await bootRuntime(env as unknown as WorkerEnv, { fetch: slowFetch });
    await call(runtime, 10);
    peak = 0;
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => call(runtime, 20 + i)));
    for (const r of results) expect((r.result as { isError?: boolean }).isError).not.toBe(true);
    expect(peak).toBe(2); // MB_CONCURRENCY=2: reached, never exceeded
  });

  it('fails closed when the object cannot be reached', async () => {
    const broken = {
      idFromName: () => ({}),
      get: () => ({
        hit: async () => {
          throw new Error('object unavailable');
        },
        acquire: async () => {
          throw new Error('object unavailable');
        },
        release: async () => undefined,
        setBackoff: async () => undefined,
        backoffUntil: async () => {
          throw new Error('object unavailable');
        },
      }),
    };
    const before = fake.requests.length;
    const runtime = await bootRuntime({ ...envOf(), LIMITER: broken } as WorkerEnv, { fetch: fake.fetch });
    const msg = await call(runtime, 40);
    const result = msg.result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('MB_RATE_LIMITED');
    expect(fake.requests.length).toBe(before); // nothing was sent to Mirakl
  });
});

function envOf(): Record<string, unknown> {
  const e = env as unknown as Record<string, unknown>;
  return {
    DB: e['DB'],
    MB_MASTER_KEY: e['MB_MASTER_KEY'],
    MB_PUBLIC_URL: 'https://mcp.example.test',
    MB_PLAN: 'paid',
    MB_CONCURRENCY: '2',
  };
}
