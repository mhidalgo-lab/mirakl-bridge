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
import { PLANS } from '../src/plans.ts';
import { mcpRequest, rpcResult, type SeededWorld, seedWorld } from './world.ts';

let world: SeededWorld;
beforeAll(async () => {
  world = await seedWorld();
});

const ON = { MB_OTEL: 'true', MB_OTEL_ENDPOINT: 'https://collector.example.test' };

async function call(extra: Record<string, string>, failing: boolean, id: number, refused = false) {
  const exports: Array<{ url: string; body: string }> = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fake = new FakeMirakl();
  const runtime = await bootRuntime({ ...(env as unknown as WorkerEnv), ...extra } as WorkerEnv, {
    // Mirakl refusing the request makes the tool fail, which is what a log record is for.
    fetch: refused ? async () => new Response('{}', { status: 400 }) : fake.fetch,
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
    expect(r.exports.length).toBeLessThanOrEqual(PLANS.free.spareSubrequests);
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

  it('sends the log record on a plan with room for all signals, and leaves it out on Free', async () => {
    const paths = async (plan: string, id: number) => {
      const r = await call({ ...ON, MB_PLAN: plan }, false, id, true);
      expect(r.isError).toBe(true);
      return r.exports.map((e) => new URL(e.url).pathname).sort();
    };
    expect(await paths('free', 4)).toEqual(['/v1/metrics', '/v1/traces']);
    expect(await paths('paid', 5)).toEqual(['/v1/logs', '/v1/metrics', '/v1/traces']);
  });

  it('checks its settings', () => {
    const base = { MB_PUBLIC_URL: 'https://mcp.example.test' };
    expect(parseWorkerEnv({ ...base, ...ON }).telemetry?.endpoint).toBe(ON.MB_OTEL_ENDPOINT);
    expect(parseWorkerEnv(base).telemetry).toBeUndefined();
    expect(() => parseWorkerEnv({ ...base, MB_OTEL: 'true' })).toThrow(/MB_OTEL_ENDPOINT/);
    expect(() => parseWorkerEnv({ ...base, MB_OTEL_INTERVAL_MS: '5000' })).toThrow(/not a Worker setting/);
  });
});
