// SPDX-License-Identifier: Apache-2.0
// The shared upstream gate (P2-07): two callers, one store.
import { describe, expect, it } from 'vitest';
import {
  type Clock,
  callMirakl,
  createUpstreamGate,
  type GatePolicy,
  isMbError,
  LimiterPool,
  memoryGateStore,
  operations,
  type UpstreamGate,
} from '../src/index.ts';
import { FakeMirakl, operatorConnection, testContext } from './harness/index.ts';

function world() {
  let t = 1_000_000;
  const clock: Clock = { now: () => t };
  const sleep = async (ms: number) => {
    t += ms;
  };
  const store = memoryGateStore(clock);
  const gate = (policy: GatePolicy = {}) => createUpstreamGate(store, { sleep, ...policy }, clock);
  return {
    clock,
    store,
    gate,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

const noWait = { sleep: async () => {}, jitter: () => 0 };

describe('createUpstreamGate', () => {
  it('never lets more than the concurrency limit through, across two callers', async () => {
    const w = world();
    const a = w.gate({ concurrency: 2, maxWaitMs: 200, pollMs: 50 });
    const b = w.gate({ concurrency: 2, maxWaitMs: 200, pollMs: 50 });
    const r1 = await a.enter('crd_1', 'OR11');
    const r2 = await b.enter('crd_1', 'OR11');
    const refused = await a.enter('crd_1', 'OR11').catch((e: unknown) => e);
    expect(isMbError(refused) && refused.code).toBe('MB_RATE_LIMITED');
    // Another credential is not affected.
    await (await b.enter('crd_2', 'OR11'))();
    await r1();
    await (await b.enter('crd_1', 'OR11'))();
    await r2();
  });

  it('waits for a lease that frees up within the wait', async () => {
    const w = world();
    const g = w.gate({ concurrency: 1, maxWaitMs: 1_000, pollMs: 100 });
    const first = await g.enter('crd_1', 'OR11');
    let freed = false;
    const second = createUpstreamGate(
      w.store,
      {
        concurrency: 1,
        maxWaitMs: 1_000,
        pollMs: 100,
        sleep: async (ms) => {
          w.advance(ms);
          if (!freed) {
            freed = true;
            await first();
          }
        },
      },
      w.clock,
    );
    await (await second.enter('crd_1', 'OR11'))();
    expect(freed).toBe(true);
  });

  it('refuses with the limit, a hint and retryAfterMs when pacing is used up', async () => {
    const w = world();
    const g = w.gate({ pacing: { requests: 2, windowMs: 60_000 } });
    await (await g.enter('crd_1', 'OR11'))();
    await (await g.enter('crd_1', 'OR11'))();
    const e = await g.enter('crd_1', 'OR11').catch((x: unknown) => x);
    expect(isMbError(e)).toBe(true);
    if (!isMbError(e)) return;
    expect(e.code).toBe('MB_RATE_LIMITED');
    expect(e.message).toContain('shared limit for OR11 requests on this credential');
    expect(e.hint).toMatch(/Try again in about \d+ s/);
    expect(e.localDetails).toBe(true);
    expect(e.details?.['limit']).toBe('pacing');
    expect(e.details?.['retryAfterMs']).toBeGreaterThan(0);
    // Another operation code has its own window; a refused try did not leave a lease behind.
    await (await g.enter('crd_1', 'OR21'))();
    await (await g.enter('crd_1', 'OR21'))();
  });

  it('waits for a window that resets soon, and starts a new one after it', async () => {
    const w = world();
    const g = w.gate({ pacing: { requests: 1, windowMs: 1_000 }, maxWaitMs: 2_000 });
    await (await g.enter('crd_1', 'OR11'))();
    await (await g.enter('crd_1', 'OR11'))();
  });

  it('a 429 for one caller makes another caller wait, or refuse when the pause is long', async () => {
    const w = world();
    const a = w.gate({ maxWaitMs: 3_000 });
    const b = w.gate({ maxWaitMs: 3_000 });
    await a.backoff('crd_1', 'OR11', 1_000);
    const before = w.clock.now();
    await (await b.enter('crd_1', 'ST11'))(); // other operation, same credential: waits the pause out
    expect(w.clock.now() - before).toBeGreaterThanOrEqual(1_000);
    await a.backoff('crd_1', 'OR11', 9_000);
    const e = await b.enter('crd_1', 'OR11').catch((x: unknown) => x);
    expect(isMbError(e) && e.details?.['limit']).toBe('backoff');
    expect(isMbError(e) && e.details?.['retryAfterMs']).toBeGreaterThan(3_000);
    await (await b.enter('crd_2', 'OR11'))();
  });

  it('keeps a real Retry-After up to 120 seconds and uses a default without Retry-After', async () => {
    const w = world();
    const g = w.gate();
    await g.backoff('crd_1', 'OR11', 600_000);
    expect(await w.store.backoffUntil('bo:crd_1', w.clock.now())).toBe(w.clock.now() + 120_000);
    await g.backoff('crd_2', 'OR11', undefined);
    expect(await w.store.backoffUntil('bo:crd_2', w.clock.now())).toBe(w.clock.now() + 2_000);
  });

  it('release is idempotent and an expired lease frees itself', async () => {
    const w = world();
    const g = w.gate({ concurrency: 1, leaseTtlMs: 5_000, maxWaitMs: 100, pollMs: 50 });
    const r = await g.enter('crd_1', 'OR11');
    await r();
    await r();
    const held = await g.enter('crd_1', 'OR11');
    w.advance(6_000);
    await (await g.enter('crd_1', 'OR11'))();
    await held();
  });

  it('validates its policy', () => {
    const w = world();
    expect(() => w.gate({ concurrency: 0 })).toThrow(RangeError);
    expect(() => w.gate({ concurrency: 26 })).toThrow(RangeError);
    expect(() => w.gate({ maxWaitMs: 10_001 })).toThrow(RangeError);
    expect(() => w.gate({ pacing: { requests: 0, windowMs: 1000 } })).toThrow(RangeError);
  });
});

describe('callMirakl with a gate', () => {
  function gatedCtx(fake: FakeMirakl, gate: UpstreamGate | undefined, limit?: number) {
    const ctx = testContext({
      fetch: fake.fetch,
      ...(limit === undefined ? {} : { limits: { callBudget: limit } }),
    });
    const services = {
      ...ctx.services,
      limiters: new LimiterPool(3),
      ...(gate === undefined ? {} : { upstreamGate: gate }),
    };
    return { ...ctx, services };
  }

  it('without a gate, behaviour is unchanged', async () => {
    const fake = new FakeMirakl({ failFirst: 1, retryAfter: '0' });
    const ctx = gatedCtx(fake, undefined);
    const r = await callMirakl(ctx, operatorConnection(), operations.VERSION, {}, noWait);
    expect(r.attempts).toBe(2);
    expect(ctx.budget.used).toBe(2);
  });

  it('calls enter per attempt and always releases, also when the request fails', async () => {
    const calls: string[] = [];
    const gate: UpstreamGate = {
      enter: async (c, op) => {
        calls.push(`enter ${c} ${op}`);
        return async () => {
          calls.push('release');
        };
      },
      backoff: async () => {},
    };
    const fake = new FakeMirakl({ failFirst: 1, retryAfter: '0' });
    const ctx = gatedCtx(fake, gate);
    const conn = operatorConnection();
    await callMirakl(ctx, conn, operations.VERSION, {}, noWait);
    expect(calls).toEqual([
      `enter ${conn.credentialId} V01`,
      'release',
      `enter ${conn.credentialId} V01`,
      'release',
    ]);
    calls.length = 0;
    const throwing = gatedCtx(new FakeMirakl({ status: 401 }), gate);
    await callMirakl(throwing, conn, operations.SHOPS, {}, noWait).catch(() => {});
    expect(calls).toEqual([`enter ${conn.credentialId} S20`, 'release']);
  });

  it('a refusal does not spend the budget and is not retried', async () => {
    const gate: UpstreamGate = {
      enter: async () => {
        throw new Error('refused');
      },
      backoff: async () => {},
    };
    const fake = new FakeMirakl();
    const ctx = gatedCtx(fake, gate);
    await expect(callMirakl(ctx, operatorConnection(), operations.VERSION, {}, noWait)).rejects.toThrow(
      'refused',
    );
    expect(ctx.budget.used).toBe(0);
    expect(fake.apiRequests).toHaveLength(0);
  });

  it('an upstream 429 backs off the credential for everyone, with the Retry-After it was given', async () => {
    const backoffs: Array<[string, string, number | undefined]> = [];
    const gate: UpstreamGate = {
      enter: async () => async () => {},
      backoff: async (c, op, ms) => {
        backoffs.push([c, op, ms]);
      },
    };
    const ctx = gatedCtx(new FakeMirakl({ status: 429 }), gate);
    const conn = operatorConnection();
    await callMirakl(ctx, conn, operations.SHOPS, {}, { ...noWait, maxAttempts: 1 }).catch(() => {});
    expect(backoffs).toEqual([[conn.credentialId, 'S20', undefined]]);
  });

  it('two contexts sharing one store: a 429 to one makes the other refuse', async () => {
    const w = world();
    const gate = w.gate({ maxWaitMs: 1_000 });
    const conn = operatorConnection();
    const limited = gatedCtx(new FakeMirakl({ status: 429, retryAfter: '9' }), gate);
    await callMirakl(limited, conn, operations.SHOPS, {}, { ...noWait, maxAttempts: 1 }).catch(() => {});
    const other = new FakeMirakl();
    const ctx = gatedCtx(other, gate);
    const e = await callMirakl(ctx, conn, operations.VERSION, {}, noWait).catch((x: unknown) => x);
    expect(isMbError(e) && e.code).toBe('MB_RATE_LIMITED');
    expect(other.apiRequests).toHaveLength(0);
    expect(ctx.budget.used).toBe(0);
  });
});

describe('a wait ends when the call is stopped (ADR-0030)', () => {
  it('leaves the limiter queue and gives the slot to the next caller', async () => {
    const limiter = new LimiterPool(1).for('crd_1');
    let release: () => void = () => undefined;
    const holder = limiter.run(() => new Promise<void>((resolve) => (release = resolve)));
    const stop = new AbortController();
    let ran = false;
    const stopped = limiter.run(async () => {
      ran = true;
    }, stop.signal);
    const next = limiter.run(async () => 'next');
    stop.abort();
    await expect(stopped).rejects.toThrow(/time/i);
    release();
    await holder;
    expect(await next).toBe('next');
    expect(ran).toBe(false);
  });

  it('stops waiting at the shared gate without taking a lease', async () => {
    const w = world();
    const stop = new AbortController();
    const g = createUpstreamGate(
      w.store,
      { concurrency: 1, sleep: () => new Promise<void>(() => undefined) },
      w.clock,
    );
    const release = await g.enter('crd_1', 'OR11');
    const waiting = g.enter('crd_1', 'OR11', undefined, stop.signal);
    await new Promise((resolve) => setTimeout(resolve, 5));
    stop.abort();
    await expect(waiting).rejects.toThrow(/time/i);
    await release();
    await (await g.enter('crd_1', 'OR11'))();
  });
});
