// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { ErrorCode, MbError } from '../src/index.ts';
import { readAhead } from '../src/mirakl/read-ahead.ts';
import { oauthConnection, operatorConnection, testContext } from './harness/index.ts';

const context = (budget = 20, maxResponseBytes = 1024 * 1024) =>
  testContext({ fetch: async () => new Response(), limits: { callBudget: budget, maxResponseBytes } });

/** Reads that record how many ran at once; `fail` gives the error a read throws the first time it runs. */
function reads(n: number, fail: Record<number, unknown> = {}) {
  const started: number[] = [];
  let running = 0;
  let most = 0;
  const failed = new Set<number>();
  const list = Array.from({ length: n }, (_, i) => async () => {
    started.push(i);
    most = Math.max(most, ++running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    if (i in fail && !failed.has(i)) {
      failed.add(i);
      throw fail[i];
    }
    return i;
  });
  return { list, started, most: () => most };
}

const noSlot = new MbError(ErrorCode.RateLimited, 'held back', { details: { limit: 'concurrency' } });

const conn = operatorConnection();

describe('readAhead', () => {
  it('runs the first alone, then at most the concurrency side by side', async () => {
    const r = reads(7);
    const ahead = await readAhead(context(40), conn, r.list);
    expect(r.started).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(r.most()).toBe(3);
    expect(await Promise.all(ahead.map((read) => read()))).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(r.started).toHaveLength(7);
  });

  it('sends nothing ahead when the budget cannot hold every attempt', async () => {
    const r = reads(4);
    const ahead = await readAhead(context(9), conn, r.list, { proven: true });
    expect(r.started).toEqual([]);
    expect(ahead).toEqual(r.list);
  });

  it('starts no further read after a failure, and replays it in its place', async () => {
    const boom = new Error('boom');
    const r = reads(8, { 1: boom });
    const ahead = await readAhead(context(40), conn, r.list);
    expect(r.started).toEqual([0, 1, 2, 3]);
    await expect((ahead[1] as () => Promise<number>)()).rejects.toBe(boom);
    expect(await (ahead[5] as () => Promise<number>)()).toBe(5);
  });

  it('runs again, in turn, a read the shared gate refused for lack of a slot', async () => {
    const r = reads(3, { 2: noSlot });
    const ahead = await readAhead(context(), conn, r.list);
    expect(await (ahead[2] as () => Promise<number>)()).toBe(2);
    expect(r.started).toEqual([0, 1, 2, 2]);
  });

  it('reads ahead only while the responses fit the memory bound', async () => {
    const fits = reads(6);
    await readAhead(context(40, 4 * 1024 * 1024), conn, fits.list, { proven: true });
    expect(fits.most()).toBe(3);
    for (const [n, bytes] of [
      [7, 4 * 1024 * 1024],
      [2, 16 * 1024 * 1024],
    ] as const) {
      const r = reads(n);
      expect(await readAhead(context(40, bytes), conn, r.list, { proven: true })).toEqual(r.list);
      expect(r.started).toEqual([]);
    }
  });

  it('reserves a token exchange per attempt while the OAuth token is not kept', async () => {
    const oauth = oauthConnection();
    const kept = context(20);
    kept.services.tokenCache.set(oauth.credentialId, 'token', 60_000);
    const cached = reads(5);
    await readAhead(kept, oauth, cached.list, { proven: true });
    expect(cached.started).toHaveLength(5);
    const uncached = reads(5);
    await readAhead(context(20), oauth, uncached.list, { proven: true });
    expect(uncached.started).toEqual([]);
  });

  it('takes a cached answer as no proof of the credential', async () => {
    const started: number[] = [];
    const list = [0, 1, 2, 3].map((i) => async () => {
      started.push(i);
      if (i === 1) throw new Error('refused');
      return { attempts: i === 0 ? 0 : 1 };
    });
    await readAhead(context(40), conn, list);
    expect(started).toEqual([0, 1]);
  });
});
