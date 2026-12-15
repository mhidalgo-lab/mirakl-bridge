// SPDX-License-Identifier: Apache-2.0
// Review and audit fixes of the upstream side: fair share per caller, time limit, token exchange through the gate,
// long Retry-After pauses, bounded limiter pool, observer of a failing context.
import { describe, expect, it } from 'vitest';
import {
  buildMcpServer,
  type Clock,
  callMirakl,
  createUpstreamGate,
  type GatePolicy,
  isMbError,
  LimiterPool,
  memoryGateStore,
  operations,
  type ToolCallEvent,
  type UpstreamGate,
} from '../src/index.ts';
import { FakeMirakl, oauthConnection, operatorConnection, testContext } from './harness/index.ts';

function world() {
  let t = 1_000_000;
  const clock: Clock = { now: () => t };
  const sleep = async (ms: number) => {
    t += ms;
  };
  const store = memoryGateStore(clock);
  return {
    clock,
    store,
    gate: (policy: GatePolicy = {}) => createUpstreamGate(store, { sleep, ...policy }, clock),
    advance: (ms: number) => {
      t += ms;
    },
  };
}
const noWait = { sleep: async () => {}, jitter: () => 0 };

describe('fair share of a credential window per caller', () => {
  it('stops one caller at half the window and leaves the rest to others', async () => {
    const w = world();
    const g = w.gate({ pacing: { requests: 10, windowMs: 60_000 }, maxWaitMs: 100 });
    for (let i = 0; i < 5; i++) await (await g.enter('crd_1', 'OR11', 'u:alice'))();
    const e = await g.enter('crd_1', 'OR11', 'u:alice').catch((x: unknown) => x);
    expect(isMbError(e) && e.code).toBe('MB_RATE_LIMITED');
    expect(isMbError(e) && e.message).toContain('your share of');
    expect(isMbError(e) && e.details?.['limit']).toBe('share');
    // A refusal for the share took nothing from the shared window: five slots are still there for others.
    for (let i = 0; i < 5; i++) await (await g.enter('crd_1', 'OR11', 'u:bob'))();
    // Another operation and another credential have their own shares.
    await (await g.enter('crd_1', 'OR21', 'u:alice'))();
    await (await g.enter('crd_2', 'OR11', 'u:alice'))();
  });

  it('applies no share without a caller (stdio) and validates the knob', async () => {
    const w = world();
    const g = w.gate({ pacing: { requests: 4, windowMs: 60_000 } });
    for (let i = 0; i < 4; i++) await (await g.enter('crd_1', 'OR11'))();
    expect(() => w.gate({ share: 0 })).toThrow(RangeError);
    expect(() => w.gate({ share: 1.5 })).toThrow(RangeError);
    const full = w.gate({ share: 1, pacing: { requests: 3, windowMs: 60_000 } });
    for (let i = 0; i < 3; i++) await (await full.enter('crd_9', 'OR11', 'u:alice'))();
  });

  it('callMirakl passes ToolContext.callerKey to the gate', async () => {
    const seen: Array<string | undefined> = [];
    const gate: UpstreamGate = {
      enter: async (_c, _o, caller) => {
        seen.push(caller);
        return async () => {};
      },
      backoff: async () => {},
    };
    const ctx = testContext({ fetch: new FakeMirakl().fetch });
    const withGate = { ...ctx, callerKey: 'u:alice', services: { ...ctx.services, upstreamGate: gate } };
    await callMirakl(withGate, operatorConnection(), operations.VERSION, {}, noWait);
    expect(seen).toEqual(['u:alice']);
  });
});

describe('a long Retry-After pauses the credential for real', () => {
  it('stores up to 120 s, while enter still refuses instead of waiting past maxWaitMs', async () => {
    const w = world();
    const g = w.gate({ maxWaitMs: 3_000 });
    await g.backoff('crd_1', 'OR11', 90_000);
    expect(await w.store.backoffUntil('bo:crd_1', w.clock.now())).toBe(w.clock.now() + 90_000);
    const before = w.clock.now();
    const e = await g.enter('crd_1', 'OR11').catch((x: unknown) => x);
    expect(isMbError(e) && e.details?.['limit']).toBe('backoff');
    expect(isMbError(e) && e.details?.['retryAfterMs']).toBeGreaterThan(80_000);
    expect(w.clock.now()).toBe(before); // refused, never waited
  });
});

describe('OAuth token exchanges go through the gate', () => {
  it('enters for the credential with operation AUTH, then once more for the request, never nested', async () => {
    let held = 0;
    let maxHeld = 0;
    const calls: string[] = [];
    const gate: UpstreamGate = {
      enter: async (_c, op, caller) => {
        calls.push(`${op}:${caller}`);
        held++;
        maxHeld = Math.max(maxHeld, held);
        return async () => {
          held--;
        };
      },
      backoff: async () => {},
    };
    const conn = oauthConnection();
    const fake = new FakeMirakl();
    const ctx = testContext({ fetch: fake.fetch, connections: [conn] });
    const gated = { ...ctx, callerKey: 'u:alice', services: { ...ctx.services, upstreamGate: gate } };
    await callMirakl(gated, conn, operations.SHOPS, {}, noWait);
    expect(calls).toEqual(['AUTH:u:alice', 'S20:u:alice']);
    expect(maxHeld).toBe(1);
    expect(fake.tokenExchanges).toBe(1);
    expect(gated.budget.used).toBe(2);
  });

  it('a gate refusal of the exchange sends nothing and spends nothing', async () => {
    const gate: UpstreamGate = {
      enter: async (_c, op) => {
        if (op === 'AUTH') throw new Error('refused');
        return async () => {};
      },
      backoff: async () => {},
    };
    const conn = oauthConnection();
    const fake = new FakeMirakl();
    const ctx = testContext({ fetch: fake.fetch, connections: [conn] });
    const gated = { ...ctx, services: { ...ctx.services, upstreamGate: gate } };
    await expect(callMirakl(gated, conn, operations.SHOPS, {}, noWait)).rejects.toThrow('refused');
    expect(fake.requests).toHaveLength(0);
    expect(gated.budget.used).toBe(0);
  });
});

describe('the request time limit stops upstream work', () => {
  const hanging = (aborted: { n: number }) =>
    ((_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted.n++;
          reject(new DOMException('aborted', 'AbortError'));
        });
      })) as never;

  it('aborts the fetch in flight and ends with MB_UPSTREAM_TIMEOUT', async () => {
    const aborted = { n: 0 };
    const controller = new AbortController();
    const ctx = { ...testContext({ fetch: hanging(aborted) }), signal: controller.signal };
    const pending = callMirakl(ctx, operatorConnection(), operations.VERSION, {}, noWait).catch(
      (e: unknown) => e,
    );
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    const e = await pending;
    expect(isMbError(e) && e.code).toBe('MB_UPSTREAM_TIMEOUT');
    expect(aborted.n).toBe(1);
  });

  it('sends nothing when already aborted, and stops a retry wait', async () => {
    const fake = new FakeMirakl();
    const done = new AbortController();
    done.abort();
    const early = { ...testContext({ fetch: fake.fetch }), signal: done.signal };
    const e = await callMirakl(early, operatorConnection(), operations.VERSION, {}, noWait).catch(
      (x: unknown) => x,
    );
    expect(isMbError(e) && e.code).toBe('MB_UPSTREAM_TIMEOUT');
    expect(fake.requests).toHaveLength(0);

    const controller = new AbortController();
    const flaky = new FakeMirakl({ failFirst: 5, retryAfter: '0' });
    const ctx = { ...testContext({ fetch: flaky.fetch }), signal: controller.signal };
    const slow = (ms: number) =>
      new Promise<void>((resolve) => {
        controller.abort(); // the time limit fires while the retry waits
        setTimeout(resolve, ms);
      });
    const t0 = Date.now();
    const r = await callMirakl(ctx, operatorConnection(), operations.VERSION, {}, { sleep: slow }).catch(
      (x: unknown) => x,
    );
    expect(isMbError(r) && r.code).toBe('MB_UPSTREAM_TIMEOUT');
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(flaky.apiRequests).toHaveLength(1);
  });

  it('aborts the OAuth token exchange too', async () => {
    const aborted = { n: 0 };
    const controller = new AbortController();
    const conn = oauthConnection();
    const ctx = {
      ...testContext({ fetch: hanging(aborted), connections: [conn] }),
      signal: controller.signal,
    };
    const pending = callMirakl(ctx, conn, operations.SHOPS, {}, noWait).catch((e: unknown) => e);
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    const e = await pending;
    expect(isMbError(e) && e.code).toBe('MB_UPSTREAM_TIMEOUT');
    expect(aborted.n).toBe(1);
  });
});

describe('LimiterPool is bounded', () => {
  it('evicts idle limiters beyond the cap, least recently used first', () => {
    const pool = new LimiterPool(3, 3);
    pool.for('a');
    pool.for('b');
    pool.for('c');
    pool.for('a'); // a is now the most recent
    pool.for('d');
    expect(pool.size).toBe(3);
    const a = pool.for('a');
    expect(pool.for('a')).toBe(a); // kept
    expect(pool.size).toBe(3);
  });

  it('never evicts a limiter with work in flight', async () => {
    const pool = new LimiterPool(1, 2);
    const busy = pool.for('busy');
    let release: () => void = () => {};
    const running = busy.run(() => new Promise<void>((r) => (release = r)));
    for (let i = 0; i < 20; i++) pool.for(`other-${i}`);
    expect(pool.for('busy')).toBe(busy);
    expect(pool.size).toBeLessThanOrEqual(2);
    release();
    await running;
  });

  it('stays bounded under many credentials', () => {
    const pool = new LimiterPool(3);
    for (let i = 0; i < 5_000; i++) pool.for(`cred-${i}`);
    expect(pool.size).toBeLessThanOrEqual(1_000);
  });
});

describe('buildMcpServer observer', () => {
  it('observes MB_INTERNAL when the context cannot be built', async () => {
    const { Client } = await import('@modelcontextprotocol/client');
    const { InMemoryTransport } = await import('@modelcontextprotocol/server');
    const { CORE_TOOLS } = await import('../src/index.ts');
    const events: ToolCallEvent[] = [];
    const server = buildMcpServer({
      tools: CORE_TOOLS,
      contextFor: () => {
        throw new Error('boom');
      },
      onToolCall: (e) => events.push(e),
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    const client = new Client({ name: 't', version: '0' });
    await client.connect(ct);
    const res = await client.callTool({ name: 'whoami', arguments: {} });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).not.toContain('boom');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ tool: 'whoami', status: 'error', errorCode: 'MB_INTERNAL' });
  });
});
