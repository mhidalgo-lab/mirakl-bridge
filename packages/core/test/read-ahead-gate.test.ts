// SPDX-License-Identifier: Apache-2.0
// P9-03: reading ahead under the real shared gate and the real query cache. A part is not lost, and no request more
// goes out, than one by one.
import { describe, expect, it } from 'vitest';
import {
  createUpstreamGate,
  type FetchLike,
  memoryGateStore,
  QueryCache,
  systemClock,
} from '../src/index.ts';
import { FakeMirakl, operatorConnection } from './harness/index.ts';
import { connect } from './helpers.ts';

const gate = () => createUpstreamGate(memoryGateStore(systemClock), { maxWaitMs: 50 }, systemClock);
const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const waitingOrders = (url: string) => url.includes('order_state_codes=WAITING_ACCEPTANCE');
const lateOrders = (url: string) => url.includes('order_state_codes=SHIPPING');
const partsRead = (structured: Record<string, unknown> | undefined) =>
  (structured?.['coverage'] as { status: string }[] | undefined)?.map((c) => c.status);

describe('reading ahead under the shared gate', () => {
  it('keeps every part when one read is rate limited and the pause outlasts the gate wait', async () => {
    const fake = new FakeMirakl();
    let limited = 0;
    const fetch: FetchLike = async (input, init) => {
      const url = String(input);
      if (waitingOrders(url) && limited++ === 0)
        return new Response('{}', { status: 429, headers: { 'retry-after': '1' } });
      await after(30);
      return fake.fetch(input, init);
    };
    const t = await connect(fake, undefined, {
      fetch,
      services: { upstreamGate: gate(), callConcurrency: 2 },
    });
    const r = await t.call('report_shop_health');
    expect(r.isError, r.text).toBe(false);
    expect(partsRead(r.structured)).not.toContain('unavailable');
    expect(partsRead(r.structured)).toEqual(Array(6).fill('read'));
  });

  it('waits out a pause another read caused, when it meets it on a retry', async () => {
    const fake = new FakeMirakl();
    const seen = { waiting: 0, late: 0 };
    const fetch: FetchLike = async (input, init) => {
      const url = String(input);
      if (waitingOrders(url) && seen.waiting++ === 0) {
        await after(30);
        return new Response('{}', { status: 503, headers: { 'retry-after': '0' } });
      }
      if (lateOrders(url) && seen.late++ === 0)
        return new Response('{}', { status: 429, headers: { 'retry-after': '1' } });
      return fake.fetch(input, init);
    };
    const t = await connect(fake, undefined, {
      fetch,
      services: { upstreamGate: gate(), callConcurrency: 2 },
    });
    // The first read's retry comes within half a second: the pause of one second the second read set is still on.
    const r = await t.call('report_shop_health');
    expect(partsRead(r.structured)).toEqual(Array(6).fill('read'));
  });

  it('does not run again a read the gate refused on its retry', async () => {
    const fake = new FakeMirakl();
    const shared = gate();
    let sent = 0;
    const fetch: FetchLike = async (input, init) => {
      const url = String(input);
      if (waitingOrders(url)) {
        sent++;
        await after(20);
        await shared.backoff(operatorConnection().credentialId, 'OR11', 800);
        return new Response('{}', { status: 503, headers: { 'retry-after': '0' } });
      }
      if (lateOrders(url)) await after(1_500);
      return fake.fetch(input, init);
    };
    const t = await connect(fake, undefined, {
      fetch,
      services: { upstreamGate: shared, callConcurrency: 2 },
    });
    const r = await t.call('report_shop_health');
    expect(r.isError, r.text).toBe(false);
    // Two attempts: the pause was waited out once, met again, and the read was not started over.
    expect(sent).toBe(2);
  });

  it('sends one request with a refused key, though the shop list is still cached', async () => {
    const fake = new FakeMirakl();
    let revoked = false;
    let refused = 0;
    const fetch: FetchLike = async (input, init) => {
      if (!revoked) return fake.fetch(input, init);
      refused++;
      return new Response('{}', { status: 401 });
    };
    const t = await connect(fake, undefined, {
      fetch,
      services: { queryCache: new QueryCache({ clock: systemClock }) },
    });
    expect((await t.call('report_shop_health')).isError).toBe(false);
    revoked = true;
    const r = await t.call('report_shop_health');
    expect(r.isError).toBe(true);
    expect(refused).toBe(1);
  });
});
