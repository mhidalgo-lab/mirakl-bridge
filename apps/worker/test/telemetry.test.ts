// SPDX-License-Identifier: Apache-2.0
// Self-monitoring under workerd (ADR-0029): exports go out through waitUntil, at most one request per signal, after
// the answer; off means no request.
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { createLogger } from '@mirakl-bridge/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { bootRuntime } from '../src/boot.ts';
import { parseWorkerEnv, type WorkerEnv } from '../src/env.ts';
import {
  D1_COST,
  derivedCallBudget,
  derivedWriteCostCeiling,
  PLANS,
  TELEMETRY_SUBREQUESTS,
} from '../src/plans.ts';
import { mcpRequest, rpcResult, type SeededWorld, seedWorld } from './world.ts';

let world: SeededWorld;
beforeAll(async () => {
  world = await seedWorld();
});

const ON = { MB_OTEL: 'true', MB_OTEL_ENDPOINT: 'https://collector.example.test' };

async function call(extra: Record<string, string>, failing: boolean, id: number) {
  const exports: Array<{ url: string; body: string }> = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fake = new FakeMirakl();
  const runtime = await bootRuntime({ ...(env as unknown as WorkerEnv), ...extra } as WorkerEnv, {
    fetch: fake.fetch,
    telemetryFetch: async (url, init) => {
      exports.push({ url, body: String(init.body) });
      await gate;
      if (failing) throw new Error('down');
      return new Response('{}');
    },
    logger: createLogger({ level: 'error', sink: () => undefined }),
  });
  const ctx = createExecutionContext();
  const res = await runtime.app.fetch(
    mcpRequest(
      world,
      { method: 'tools/call', params: { name: 'search_orders', arguments: { limit: 1 } } },
      id,
    ),
    {},
    ctx,
  );
  // The answer is complete while the collector still has not answered.
  const answer = (await rpcResult(res)).result as { isError?: boolean };
  release();
  await waitOnExecutionContext(ctx);
  return { status: res.status, isError: answer.isError === true, exports };
}

describe('worker telemetry', () => {
  it('sends one request per signal after the answer, with delta metrics', async () => {
    const r = await call(ON, false, 1);
    expect(r).toMatchObject({ status: 200, isError: false });
    expect(r.exports.map((e) => new URL(e.url).pathname).sort()).toEqual(['/v1/metrics', '/v1/traces']);
    expect(r.exports.length).toBeLessThanOrEqual(TELEMETRY_SUBREQUESTS);
    const metrics = r.exports.find((e) => e.url.endsWith('/v1/metrics'))?.body ?? '';
    expect(metrics).toContain('"aggregationTemporality":1');
    expect(metrics).not.toContain('service.instance.id');
  });

  it('answers the same when the collector fails', async () => {
    expect(await call(ON, true, 2)).toMatchObject({ status: 200, isError: false });
  });

  it('sends nothing when off', async () => {
    const r = await call({ MB_OTEL_ENDPOINT: ON.MB_OTEL_ENDPOINT }, false, 3);
    expect(r.exports).toEqual([]);
  });

  it('checks its settings and keeps the plan presets', () => {
    const base = { MB_PUBLIC_URL: 'https://mcp.example.test' };
    expect(parseWorkerEnv({ ...base, ...ON }).telemetry?.endpoint).toBe(ON.MB_OTEL_ENDPOINT);
    expect(parseWorkerEnv(base).telemetry).toBeUndefined();
    expect(() => parseWorkerEnv({ ...base, MB_OTEL: 'true' })).toThrow(/MB_OTEL_ENDPOINT/);
    expect(() => parseWorkerEnv({ ...base, MB_OTEL_INTERVAL_MS: '5000' })).toThrow(/not a Worker setting/);
    // The reserved exports leave the Free preset as it was: the heaviest read call and write call still fit.
    const free = PLANS.free;
    expect([free.callBudget, free.writeCostCeiling]).toEqual([5, 4]);
    const reads =
      D1_COST.fixed +
      D1_COST.firstCallExtra +
      free.callBudget * (D1_COST.perRequestWorst + 1) +
      TELEMETRY_SUBREQUESTS;
    expect(reads).toBeLessThanOrEqual(free.platform.subrequests);
    const writes =
      D1_COST.fixed +
      D1_COST.firstCallExtra +
      D1_COST.writeExtra +
      free.writeCostCeiling * (D1_COST.perRequestWorst + 1) +
      TELEMETRY_SUBREQUESTS;
    expect(writes).toBeLessThanOrEqual(free.platform.subrequests);
    expect(derivedCallBudget(free.platform)).toBe(5);
    expect(derivedWriteCostCeiling(free.platform)).toBe(4);
  });
});
