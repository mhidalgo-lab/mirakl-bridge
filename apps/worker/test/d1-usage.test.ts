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
import { mcpRequest, rpcResult, type SeededWorld, seedWorld } from './world.ts';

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
