// SPDX-License-Identifier: Apache-2.0
// What one call costs in D1 (P3-02): access in one round trip, and the rows a read-only tool call writes, measured and
// bounded so a change that adds writes to the hot path fails here. The Free plan allows 100,000 rows written a day.

import { env } from 'cloudflare:workers';
import { hashToken } from '@mirakl-bridge/auth';
import { meteredD1 } from '@mirakl-bridge/storage-d1';
import { beforeAll, describe, expect, it } from 'vitest';
import { FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { bootRuntime, type WorkerRuntime } from '../src/boot.ts';
import type { WorkerEnv } from '../src/env.ts';
import { mcpRequest, PUBLIC_URL, rpcResult, type SeededWorld, seedWorld } from './world.ts';

/** Ceilings for one read-only tool call making one upstream request. Raise only with a reason in the commit. */
export const D1_CEILING_PER_TOOL_CALL = { calls: 12, rowsWritten: 16 } as const;

let world: SeededWorld;
let runtime: WorkerRuntime;
const meter = meteredD1();
const fake = new FakeMirakl();

beforeAll(async () => {
  world = await seedWorld();
  runtime = await bootRuntime(env as unknown as WorkerEnv, { fetch: fake.fetch, onUsage: meter.onUsage });
});

describe('D1 usage', () => {
  it('resolves access in one round trip', async () => {
    meter.take();
    const row = await runtime.storage.access(await hashToken(world.token), world.slug, Date.now());
    expect(row).toBeDefined();
    expect(meter.take().calls).toBe(1);
  });

  it('bounds the D1 work of one read-only tool call', async () => {
    const call = (id: number) =>
      runtime.app.fetch(
        mcpRequest(
          world,
          { method: 'tools/call', params: { name: 'search_orders', arguments: { limit: 2 } } },
          id,
        ),
      );
    // The first call of a token also records its use (once a minute); measure a steady-state call.
    await rpcResult(await call(1));
    meter.take();
    const msg = await rpcResult(await call(2));
    expect((msg.result as { isError?: boolean }).isError).not.toBe(true);
    const usage = meter.take();
    console.error(`D1 per read-only tool call: ${JSON.stringify(usage)}`);
    expect(usage.calls).toBeLessThanOrEqual(D1_CEILING_PER_TOOL_CALL.calls);
    expect(usage.rowsWritten).toBeLessThanOrEqual(D1_CEILING_PER_TOOL_CALL.rowsWritten);
  });
});

describe('the public catalogue (ADR-0032)', () => {
  it('costs no D1 work and reaches no upstream', async () => {
    const open = await bootRuntime(
      { ...(env as unknown as WorkerEnv), MB_PUBLIC_CATALOGUE: 'true' },
      { fetch: fake.fetch, onUsage: meter.onUsage },
    );
    meter.take();
    const before = fake.requests.length;
    for (const method of ['tools/list', 'tools/call']) {
      const res = await open.app.fetch(
        new Request(`${PUBLIC_URL}/catalogue/mcp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { name: 'whoami' } }),
        }),
      );
      expect(res.status).toBe(200);
      const message = await rpcResult(res);
      expect(method === 'tools/list' ? message.result : message.error).toBeDefined();
    }
    expect(meter.take().calls).toBe(0);
    expect(fake.requests.length).toBe(before);
  });
});
