// SPDX-License-Identifier: Apache-2.0
// The query cache (ADR-0025): completed upstream answers to the reads whose `Operation` declares `cache`, per
// credential. Answers are kept as JSON text, so every reader parses its own copy and none can change another's. The
// memory tier is bounded in entries and bytes; a host may add a shared tier (the Cache API on Workers). Only completed
// answers are stored (L-201); the single flight of concurrent identical reads lives in the per-call `CallCache`.
import { TtlCache } from './cache.ts';
import type { Clock } from './context.ts';

export const QUERY_CACHE_LIMITS: {
  readonly maxEntries: number;
  readonly maxBytes: number;
  readonly maxEntryBytes: number;
} = Object.freeze({ maxEntries: 200, maxBytes: 8 * 1024 * 1024, maxEntryBytes: 1024 * 1024 });
/** No operation may declare a longer lifetime. */
export const MAX_CACHE_TTL_MS: number = 10 * 60_000;

/** A store shared between the processes of a deployment. Failures are the cache's to ignore. */
export interface SharedCacheTier {
  /** Most reads and writes one tool call may make (on Workers each is a subrequest). */
  readonly maxCallsPerToolCall: number;
  /** `key` is a hex digest: it names nothing and reveals nothing. */
  get(key: string): Promise<string | undefined>;
  put(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export interface CachedAnswer {
  /** The answer as JSON text. */
  readonly json: string;
  /** When Mirakl answered, epoch ms. */
  readonly storedAt: number;
}

/** Where an answer is filed. `digest` covers the credential's secret, the instance, the role and the full request. */
export interface CacheKey {
  readonly credentialId: string;
  readonly operationCode: string;
  readonly digest: string;
}

export interface CachePolicyLike {
  readonly ttlMs: number;
  readonly shared: boolean;
}

/**
 * The cache state of ONE tool call: what it got from the cache (reported in `meta`) and the reads in flight, so that the
 * same read asked twice inside the call is made once. Never shared between calls.
 */
export interface CallCache {
  hits: number;
  /** When the oldest cached answer used was read from Mirakl. */
  oldestStoredAt: number | undefined;
  sharedCalls: number;
  readonly inflight: Map<string, Promise<unknown>>;
}

export function createCallCache(): CallCache {
  return { hits: 0, oldestStoredAt: undefined, sharedCalls: 0, inflight: new Map() };
}

/** What the keys of the shop names resolved with a credential start with, in the metadata cache (resolve-shop.ts). */
export const shopNamesKey = (credentialId: string): string => `shop-names|${credentialId}`;

/** Records that part of this call's answer is data read at `storedAt`. */
export function noteCacheHit(call: CallCache, storedAt: number): void {
  call.hits += 1;
  call.oldestStoredAt =
    call.oldestStoredAt === undefined ? storedAt : Math.min(call.oldestStoredAt, storedAt);
}

interface Entry extends CachedAnswer {
  readonly expiresAt: number;
}

const SHARED_HEADER_RE = /^(\d{1,15}) (\d{1,15})$/;
const memoryKey = (k: CacheKey): string => `${k.credentialId}\n${k.operationCode}\n${k.digest}`;
const bytesOf = (s: string): number => new TextEncoder().encode(s).byteLength;

export class QueryCache {
  readonly #clock: Clock;
  readonly #memory: TtlCache<Entry>;
  /** Entries stored at or before these times are refused (the shared tier cannot be emptied by prefix). */
  readonly #revoked: TtlCache<number>;
  readonly #shared: SharedCacheTier | undefined;
  readonly #maxEntryBytes: number;

  constructor(options: {
    clock: Clock;
    shared?: SharedCacheTier;
    maxEntries?: number;
    maxBytes?: number;
    maxEntryBytes?: number;
  }) {
    this.#clock = options.clock;
    this.#shared = options.shared;
    this.#maxEntryBytes = options.maxEntryBytes ?? QUERY_CACHE_LIMITS.maxEntryBytes;
    this.#memory = new TtlCache<Entry>({
      max: options.maxEntries ?? QUERY_CACHE_LIMITS.maxEntries,
      maxBytes: options.maxBytes ?? QUERY_CACHE_LIMITS.maxBytes,
      sizeOf: (e) => bytesOf(e.json),
      ttlMs: MAX_CACHE_TTL_MS,
      clock: options.clock,
    });
    this.#revoked = new TtlCache<number>({ max: 1_000, ttlMs: MAX_CACHE_TTL_MS, clock: options.clock });
  }

  get size(): number {
    return this.#memory.size;
  }

  get bytes(): number {
    return this.#memory.bytes;
  }

  async get(key: CacheKey, policy: CachePolicyLike, call: CallCache): Promise<CachedAnswer | undefined> {
    const local = this.#memory.get(memoryKey(key));
    if (local !== undefined) return local;
    if (!this.#mayShare(policy, call)) return undefined;
    const entry = await this.#readShared(key, policy);
    if (entry === undefined) return undefined;
    this.#memory.set(memoryKey(key), entry, entry.expiresAt - this.#clock.now());
    return entry;
  }

  /** Stores a complete answer. One over the per-entry cap is not kept. */
  async set(key: CacheKey, json: string, policy: CachePolicyLike, call: CallCache): Promise<void> {
    if (bytesOf(json) > this.#maxEntryBytes) return;
    const storedAt = this.#clock.now();
    const entry = { json, storedAt, expiresAt: storedAt + policy.ttlMs };
    this.#memory.set(memoryKey(key), entry, policy.ttlMs);
    if (!this.#mayShare(policy, call)) return;
    try {
      await this.#shared?.put(
        key.digest,
        `${entry.storedAt} ${entry.expiresAt}\n${json}`,
        Math.ceil(policy.ttlMs / 1000),
      );
    } catch {
      // The shared tier is an optimisation: without it the next isolate asks Mirakl.
    }
  }

  /** Mirakl refused the credential (all of it), or refused it one operation: what was cached for it is dropped. */
  revoke(credentialId: string, operationCode?: string): void {
    const prefix = `${credentialId}\n${operationCode === undefined ? '' : `${operationCode}\n`}`;
    this.#memory.deletePrefix(prefix);
    this.#revoked.set(prefix, this.#clock.now());
  }

  #mayShare(policy: CachePolicyLike, call: CallCache): boolean {
    if (this.#shared === undefined || !policy.shared) return false;
    if (call.sharedCalls >= this.#shared.maxCallsPerToolCall) return false;
    call.sharedCalls += 1;
    return true;
  }

  async #readShared(key: CacheKey, policy: CachePolicyLike): Promise<Entry | undefined> {
    let raw: string | undefined;
    try {
      raw = await this.#shared?.get(key.digest);
    } catch {
      return undefined;
    }
    if (raw === undefined) return undefined;
    const cut = raw.indexOf('\n');
    const header = SHARED_HEADER_RE.exec(raw.slice(0, Math.max(0, cut)));
    if (header === null) return undefined;
    const storedAt = Number(header[1]);
    const now = this.#clock.now();
    // Never older than this build's own lifetime for the operation, whatever the entry claims.
    const expiresAt = Math.min(Number(header[2]), storedAt + policy.ttlMs);
    const revokedAt = Math.max(
      this.#revoked.get(`${key.credentialId}\n`) ?? Number.NEGATIVE_INFINITY,
      this.#revoked.get(`${key.credentialId}\n${key.operationCode}\n`) ?? Number.NEGATIVE_INFINITY,
    );
    if (expiresAt <= now || storedAt <= revokedAt) return undefined;
    return { json: raw.slice(cut + 1), storedAt, expiresAt };
  }
}
