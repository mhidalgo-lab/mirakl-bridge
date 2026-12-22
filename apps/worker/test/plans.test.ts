// SPDX-License-Identifier: Apache-2.0
// Plan presets (P3-03): the budget a plan allows is derived from its published limits and from the D1 cost measured
// here, a tool that does not fit is hidden, and `whoami` says which and why.

import { env } from 'cloudflare:workers';
import { READ_TOOLS, WRITE_TOOLS } from '@mirakl-bridge/core';
import { meteredD1 } from '@mirakl-bridge/storage-d1';
import { beforeAll, describe, expect, it } from 'vitest';
import { FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { bootRuntime, type WorkerRuntime } from '../src/boot.ts';
import { parseWorkerEnv, WorkerConfigError, type WorkerEnv } from '../src/env.ts';
import { D1_COST, derivedCallBudget, optionalShares, PLANS } from '../src/plans.ts';
import { mcpRequest, rpcResult, type SeededWorld, seedWorld } from './world.ts';

const KEY = (env as unknown as { MB_MASTER_KEY: string }).MB_MASTER_KEY;
const base = { MB_PUBLIC_URL: 'https://bridge.example.test', MB_MASTER_KEY: KEY };

describe('presets', () => {
  it('derive the budgets from the published limits and the measured D1 cost', () => {
    expect(PLANS.free.platform).toEqual({ d1Queries: 50, subrequests: 50, cpuMs: 10 });
    expect(PLANS.free.callBudget).toBe(5);
    expect(PLANS.free.maxCallBudget).toBe(5);
    expect(PLANS.free.maxResponseBytes).toBe(1_048_576);
    expect(PLANS.paid.callBudget).toBe(20);
    expect(PLANS.paid.maxCallBudget).toBe(100);
    expect(derivedCallBudget(PLANS.paid.platform)).toBeGreaterThanOrEqual(100);
  });

  it('keep the heaviest call the preset allows inside the invocation limits, even when every request is a 429', () => {
    for (const plan of Object.values(PLANS)) {
      const n = plan.maxCallBudget;
      const d1 = D1_COST.fixed + D1_COST.firstCallExtra + D1_COST.quotaExtra + n * D1_COST.perRequestWorst;
      expect(d1, plan.name).toBeLessThanOrEqual(plan.platform.d1Queries);
      // Fetches and the query cache's Cache API calls are subrequests too (ADR-0025, ADR-0028 together).
      expect(d1 + n + plan.spareSubrequests, plan.name).toBeLessThanOrEqual(plan.platform.subrequests);
      expect(plan.sharedCacheCalls, plan.name).toBeLessThanOrEqual(plan.spareSubrequests);
    }
    expect(PLANS.free.spareSubrequests).toBe(2);
    expect(PLANS.free.sharedCacheCalls).toBe(2);
    expect(PLANS.paid.sharedCacheCalls).toBe(20);
  });
});

describe('optional work: telemetry and the query cache (ADR-0029)', () => {
  const SIGNAL_SETS = [
    [],
    ['traces'],
    ['metrics'],
    ['logs'],
    ['traces', 'metrics'],
    ['traces', 'logs'],
    ['metrics', 'logs'],
    ['traces', 'metrics', 'logs'],
  ] as const;

  it('keeps the heaviest call, its telemetry and its cache calls inside the platform limit, every combination', () => {
    const perRequest = D1_COST.perRequestWorst + 1;
    for (const plan of Object.values(PLANS)) {
      const base = D1_COST.fixed + D1_COST.firstCallExtra + D1_COST.quotaExtra;
      const heaviest = [
        base + plan.maxCallBudget * perRequest,
        base + D1_COST.writeExtra + plan.writeCostCeiling * perRequest,
      ];
      for (const signals of SIGNAL_SETS)
        for (const cache of [false, true]) {
          const shares = optionalShares(plan, signals);
          const optional = shares.telemetrySignals.length + (cache ? shares.sharedCacheCalls : 0);
          for (const call of heaviest)
            expect(call + optional, `${plan.name} [${signals}] cache=${cache}`).toBeLessThanOrEqual(
              plan.platform.subrequests,
            );
        }
    }
  });

  it('serves telemetry first and gives the cache the rest, all of it with telemetry off', () => {
    expect(optionalShares(PLANS.free)).toEqual({ telemetrySignals: [], sharedCacheCalls: 2 });
    expect(optionalShares(PLANS.free, ['traces', 'metrics', 'logs'])).toEqual({
      telemetrySignals: ['traces', 'metrics'],
      sharedCacheCalls: 0,
    });
    expect(optionalShares(PLANS.free, ['logs'])).toEqual({ telemetrySignals: ['logs'], sharedCacheCalls: 1 });
    expect(optionalShares(PLANS.paid, ['traces', 'metrics', 'logs'])).toEqual({
      telemetrySignals: ['traces', 'metrics', 'logs'],
      sharedCacheCalls: 20,
    });
  });
});

describe('the write path (ADR-0024)', () => {
  it('caps the cost of a write tool so its heaviest call fits the invocation limits, 429s included', () => {
    expect(PLANS.free.writeCostCeiling).toBe(4);
    for (const plan of Object.values(PLANS)) {
      const n = plan.writeCostCeiling;
      expect(n, plan.name).toBeLessThanOrEqual(plan.maxCallBudget);
      const d1 =
        D1_COST.fixed +
        D1_COST.firstCallExtra +
        D1_COST.quotaExtra +
        n * D1_COST.perRequestWorst +
        D1_COST.writeExtra;
      expect(d1, plan.name).toBeLessThanOrEqual(plan.platform.d1Queries);
      // The leftover the optional work draws from holds for a write call too.
      expect(d1 + n + plan.spareSubrequests, `${plan.name} subrequests`).toBeLessThanOrEqual(
        plan.platform.subrequests,
      );
    }
  });

  it('serves the order and thread writes on Free (update_offers needs Paid), and the Worker passes the ceiling on', () => {
    const above = WRITE_TOOLS.filter((t) => t.cost > PLANS.free.writeCostCeiling).map((t) => t.name);
    expect(above).toEqual(['update_offers']);
    for (const t of WRITE_TOOLS) expect(t.cost, t.name).toBeLessThanOrEqual(PLANS.paid.writeCostCeiling);
    expect(parseWorkerEnv(base).app.writes?.maxCost).toBe(4);
    expect(parseWorkerEnv({ ...base, MB_PLAN: 'paid' }).app.writes?.maxCost).toBe(
      PLANS.paid.writeCostCeiling,
    );
  });
});

describe('budget reason', () => {
  it('is worded for the preset default, a tighter explicit value and the ceiling', () => {
    const reason = (e: Record<string, unknown>) => parseWorkerEnv({ ...base, ...e }).app.budgetReason;
    expect(reason({})).toBe(
      'the Free plan preset allows 5 upstream requests per call; MB_PLAN=paid on the Workers Paid plan allows more',
    );
    expect(reason({ MB_PLAN: 'paid' })).toBe(
      'the Paid plan preset gives 20 upstream requests per call by default; set MB_CALL_BUDGET up to 100 to serve more tools',
    );
    expect(reason({ MB_PLAN: 'paid', MB_CALL_BUDGET: 8 })).toMatch(
      /^MB_CALL_BUDGET sets 8 upstream requests per call, below the 100 the Paid plan preset allows/,
    );
    expect(reason({ MB_PLAN: 'paid', MB_CALL_BUDGET: 100 })).toBe(
      'MB_CALL_BUDGET sets 100, the most the Paid plan preset allows',
    );
    expect(reason({ MB_CALL_BUDGET: 5 })).toBe('MB_CALL_BUDGET sets 5, the most the Free plan preset allows');
  });
});

describe('settings', () => {
  it('default to Free and read MB_PLAN', () => {
    expect(parseWorkerEnv(base).plan.name).toBe('free');
    expect(parseWorkerEnv(base).app.limits.callBudget).toBe(5);
    const paid = parseWorkerEnv({ ...base, MB_PLAN: 'paid' });
    expect(paid.app.limits.callBudget).toBe(20);
    expect(paid.app.limits.maxResponseBytes).toBe(4 * 1024 * 1024);
    expect(() => parseWorkerEnv({ ...base, MB_PLAN: 'gold' })).toThrow(/MB_PLAN must be free or paid/);
  });

  it('let explicit settings tighten the preset and refuse to exceed it, naming the setting', () => {
    expect(parseWorkerEnv({ ...base, MB_CALL_BUDGET: 3 }).app.limits.callBudget).toBe(3);
    expect(parseWorkerEnv({ ...base, MB_PLAN: 'paid', MB_CALL_BUDGET: 100 }).app.limits.callBudget).toBe(100);
    expect(() => parseWorkerEnv({ ...base, MB_CALL_BUDGET: 6 })).toThrow(
      /MB_CALL_BUDGET is 6, above the 5 upstream requests per call the Free plan preset allows \(MB_PLAN=free\).*MB_PLAN=paid/,
    );
    expect(() => parseWorkerEnv({ ...base, MB_LIMITS_RESPONSE_BYTES: 2_000_000 })).toThrow(
      /MB_LIMITS_RESPONSE_BYTES is 2000000, above the 1048576 bytes/,
    );
    expect(() => parseWorkerEnv({ ...base, MB_PLAN: 'paid', MB_CALL_BUDGET: 101 })).toThrow(
      WorkerConfigError,
    );
  });
});

describe('measured D1 cost', () => {
  let world: SeededWorld;
  let runtime: WorkerRuntime;
  const meter = meteredD1();
  const fake = new FakeMirakl();
  let id = 1;

  beforeAll(async () => {
    world = await seedWorld();
    runtime = await bootRuntime(env as unknown as WorkerEnv, { fetch: fake.fetch, onUsage: meter.onUsage });
  });

  async function measure(name: string, args: object): Promise<{ calls: number; upstream: number }> {
    const before = fake.requests.length;
    meter.take();
    const msg = await rpcResult(
      await runtime.app.fetch(
        mcpRequest(world, { method: 'tools/call', params: { name, arguments: args } }, id++),
      ),
    );
    expect((msg.result as { isError?: boolean }).isError).not.toBe(true);
    return { calls: meter.take().calls, upstream: fake.requests.length - before };
  }

  it('is the fixed cost plus a constant per upstream request', async () => {
    await measure('whoami', { probe: false }); // the first call of a token records its use
    const none = await measure('whoami', { probe: false });
    const one = await measure('search_orders', { limit: 2 });
    const three = await measure('get_order', { order_id: 'ORD-1001-A' });
    console.error(`D1 queries: 0 upstream ${none.calls}, 1 upstream ${one.calls}, 3 upstream ${three.calls}`);
    expect(none).toEqual({ calls: D1_COST.fixed, upstream: 0 });
    expect(one).toEqual({ calls: D1_COST.fixed + D1_COST.perRequest, upstream: 1 });
    expect(three).toEqual({ calls: D1_COST.fixed + 3 * D1_COST.perRequest, upstream: 3 });
  });

  it('adds one query for a grant with a quota, whether or not there is something to settle (ADR-0028)', async () => {
    await runtime.storage.workspaces.update(world.workspaceId, {
      quotas: { callsPerDay: 100, upstreamPerDay: 1000 },
    });
    const extra = D1_COST.fixed + D1_COST.quotaExtra;
    // whoami declares two requests and makes none here: the settlement is in the audit row's batch.
    expect(await measure('whoami', { probe: false })).toEqual({ calls: extra, upstream: 0 });
    expect(await measure('get_order', { order_id: 'ORD-1001-A' })).toEqual({
      calls: extra + 2 * D1_COST.perRequest,
      upstream: 2,
    });
    await runtime.storage.workspaces.update(world.workspaceId, {
      quotas: { callsPerDay: null, upstreamPerDay: null },
    });
  });
});

describe('hiding by plan', () => {
  it('hides the tools above the Free budget, and whoami says which and why; Paid serves them', async () => {
    const world = await seedWorld();
    const fake = new FakeMirakl();
    const bootWith = (plan: string) =>
      bootRuntime(
        {
          DB: (env as unknown as WorkerEnv).DB,
          MB_MASTER_KEY: KEY,
          MB_PUBLIC_URL: 'https://mcp.example.test',
          MB_PLAN: plan,
        } as WorkerEnv,
        { fetch: fake.fetch },
      );
    const rpc = async (rt: WorkerRuntime, body: object, n: number) =>
      rpcResult(await rt.app.fetch(mcpRequest(world, body, n)));
    const names = async (rt: WorkerRuntime) =>
      (
        ((await rpc(rt, { method: 'tools/list' }, 1)).result as { tools: { name: string }[] }).tools ?? []
      ).map((t) => t.name);
    // Writes are off here, so only read tools are listed or hidden.
    const expectedHidden = READ_TOOLS.filter((t) => t.cost > PLANS.free.callBudget).map((t) => t.name);
    expect(expectedHidden.length).toBeGreaterThan(0);

    const free = await bootWith('free');
    const freeNames = await names(free);
    for (const h of expectedHidden) expect(freeNames, h).not.toContain(h);
    expect(freeNames).toContain('whoami');

    const who = await rpc(
      free,
      { method: 'tools/call', params: { name: 'whoami', arguments: { probe: false } } },
      2,
    );
    const r = who.result as { content: { text: string }[]; structuredContent: Record<string, unknown> };
    const text = r.content.map((c) => c.text).join('\n');
    expect(text).toContain('the Free plan preset allows 5 upstream requests per call');
    for (const h of expectedHidden) expect(text).toContain(h);
    expect(r.structuredContent['callBudget']).toBe(5);
    expect((r.structuredContent['hiddenByBudget'] as string[]).sort()).toEqual([...expectedHidden].sort());
    expect(String(r.structuredContent['budgetReason'])).toContain('Free plan preset');

    const paidNames = await names(await bootWith('paid'));
    for (const h of expectedHidden) expect(paidNames, h).toContain(h);
  });
});
