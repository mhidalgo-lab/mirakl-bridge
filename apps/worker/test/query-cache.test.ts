// SPDX-License-Identifier: Apache-2.0
// The shared tier of the query cache (ADR-0025) on the platform's own Cache API, under workerd.
import { createCallCache, QueryCache, systemClock } from '@mirakl-bridge/core';
import { describe, expect, it } from 'vitest';
import { CACHE_NAME, cacheApiTier } from '../src/cache.ts';
import { PLANS } from '../src/plans.ts';

const URL_ = 'https://mcp.example.test';
const key = { credentialId: 'crd_1', operationCode: 'H11', digest: 'a'.repeat(64) };
const policy = { ttlMs: 60_000, shared: true };

describe('the Cache API tier', () => {
  it('carries an answer from one isolate’s cache to another’s', async () => {
    const tier = cacheApiTier(URL_, PLANS.free);
    if (tier === undefined) throw new Error('no Cache API under workerd');
    expect(tier.maxCallsPerToolCall).toBe(PLANS.free.sharedCacheCalls);
    const writer = new QueryCache({ clock: systemClock, shared: tier });
    await writer.set(key, '{"hierarchies":[]}', policy, createCallCache());
    const reader = new QueryCache({ clock: systemClock, shared: tier });
    const found = await reader.get(key, policy, createCallCache());
    expect(found?.json).toBe('{"hierarchies":[]}');
    expect(await reader.get({ ...key, digest: 'b'.repeat(64) }, policy, createCallCache())).toBeUndefined();
  });

  it('keeps its entries out of the cache that serves visitors', async () => {
    const tier = cacheApiTier(URL_, PLANS.paid);
    await tier?.put('c'.repeat(64), 'value', 60);
    const url = `${URL_}/_mb/query-cache/${'c'.repeat(64)}`;
    const cacheStorage = (
      globalThis as unknown as { caches: { default: Cache; open(n: string): Promise<Cache> } }
    ).caches;
    expect(await cacheStorage.default.match(url)).toBeUndefined();
    const kept = await (await cacheStorage.open(CACHE_NAME)).match(url);
    expect(kept?.headers.get('cache-control')).toBe('max-age=60');
  });
});
