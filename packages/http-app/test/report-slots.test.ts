// SPDX-License-Identifier: Apache-2.0
// P9-03: on a team server a report leaves one slot of the credential's shared limit to other calls, so someone else's
// request is not refused while the report runs.
import type { FetchLike } from '@mirakl-bridge/core';
import { describe, expect, it } from 'vitest';
import { FakeMirakl } from '../../core/test/harness/index.ts';
import { harness } from './helpers.ts';

const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('a report on a shared credential', () => {
  it('does not take every slot: another call goes through while it runs', async () => {
    const upstream = new FakeMirakl();
    let inFlight = 0;
    let most = 0;
    let sideBySide: () => void = () => {};
    const reading = new Promise<void>((resolve) => {
      sideBySide = resolve;
    });
    const fetch: FetchLike = async (input, init) => {
      most = Math.max(most, ++inFlight);
      if (inFlight === 2) sideBySide();
      try {
        await after(500);
        return await upstream.fetch(input, init);
      } finally {
        inFlight--;
      }
    };
    // A wait shorter than one poll: the gate refuses at once when no slot is free (the harness clock stands still).
    // A Worker reads side by side only under a response cap small enough for its memory bound.
    const h = await harness({
      fetch,
      gate: { maxWaitMs: 50 },
      queueAcrossRequests: false,
      limits: { maxResponseBytes: 1_048_576 },
    });
    const seeded = await h.seed();
    const client = await h.connect(seeded, 'legacy');
    const report = client.callTool({ name: 'report_shop_health', arguments: {} });
    await reading;
    await after(20);
    const order = await client.callTool({ name: 'search_orders', arguments: {} });
    expect(order.isError, JSON.stringify(order.content)).not.toBe(true);
    expect((await report).isError).not.toBe(true);
    expect(most).toBe(3);
  });

  it('reads one at a time on a Worker at the default response cap, to bound what it holds', async () => {
    const upstream = new FakeMirakl();
    let inFlight = 0;
    let most = 0;
    const fetch: FetchLike = async (input, init) => {
      most = Math.max(most, ++inFlight);
      try {
        await after(20);
        return await upstream.fetch(input, init);
      } finally {
        inFlight--;
      }
    };
    const h = await harness({ fetch, queueAcrossRequests: false });
    const client = await h.connect(await h.seed(), 'legacy');
    const report = await client.callTool({ name: 'report_shop_health', arguments: {} });
    expect(report.isError).not.toBe(true);
    expect(most).toBe(1);
  });
});
