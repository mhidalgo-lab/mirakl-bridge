// SPDX-License-Identifier: Apache-2.0
// The shared tier of the query cache on Workers (ADR-0025): the Cache API, so no binding, no D1 query and no cost. It
// is per Cloudflare location and does nothing on workers.dev. Entries go to a named cache, apart from the one that
// serves visitors, under a path of the Worker's own address that names a digest: no request from outside reaches them.
import type { SharedCacheTier } from '@mirakl-bridge/core';
import type { PlanPreset } from './plans.ts';

export const CACHE_NAME = 'mirakl-bridge-query-v1';

interface CacheLike {
  match(key: string): Promise<Response | undefined>;
  put(key: string, response: Response): Promise<void>;
}

export interface CacheStorageLike {
  open(name: string): Promise<CacheLike>;
}

/** `undefined` where the platform has no Cache API. */
export function cacheApiTier(
  publicUrl: string,
  plan: Pick<PlanPreset, 'sharedCacheCalls'>,
  storage: CacheStorageLike | undefined = (globalThis as { caches?: CacheStorageLike }).caches,
): SharedCacheTier | undefined {
  if (storage === undefined) return undefined;
  const url = (key: string): string => `${publicUrl}/_mb/query-cache/${key}`;
  // Opened per operation: a promise is never kept for another request (L-201).
  return {
    maxCallsPerToolCall: plan.sharedCacheCalls,
    async get(key) {
      const found = await (await storage.open(CACHE_NAME)).match(url(key));
      return found === undefined ? undefined : await found.text();
    },
    async put(key, value, ttlSeconds) {
      await (await storage.open(CACHE_NAME)).put(
        url(key),
        new Response(value, {
          headers: { 'content-type': 'text/plain', 'cache-control': `max-age=${ttlSeconds}` },
        }),
      );
    },
  };
}
