// SPDX-License-Identifier: Apache-2.0
import type { Clock } from './context.ts';

/**
 * A small LRU with a time-to-live, for metadata that is the same for every caller of a connection, OAuth access tokens per
 * credential and the query cache (query-cache.ts). A host owns one per process. Only completed values are stored: an
 * in-flight request is never shared between calls. With `maxBytes`, the sizes `sizeOf` reports are bounded as well.
 */
export class TtlCache<V> {
  readonly #entries = new Map<string, { value: V; expires: number; bytes: number }>();
  readonly #max: number;
  readonly #ttlMs: number;
  readonly #clock: Clock;
  readonly #maxBytes: number;
  readonly #sizeOf: (value: V) => number;
  #bytes = 0;

  constructor(options: {
    max: number;
    ttlMs: number;
    clock: Clock;
    maxBytes?: number;
    sizeOf?: (value: V) => number;
  }) {
    this.#max = options.max;
    this.#ttlMs = options.ttlMs;
    this.#clock = options.clock;
    this.#maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY;
    this.#sizeOf = options.sizeOf ?? (() => 0);
  }

  get(key: string): V | undefined {
    const hit = this.#entries.get(key);
    if (hit === undefined) return undefined;
    if (hit.expires <= this.#clock.now()) {
      this.delete(key);
      return undefined;
    }
    // Refresh recency.
    this.#entries.delete(key);
    this.#entries.set(key, hit);
    return hit.value;
  }

  /** Stores a completed value; `ttlMs` shortens the cache's own lifetime for this entry (never lengthens it). */
  set(key: string, value: V, ttlMs?: number): void {
    const ttl = ttlMs === undefined ? this.#ttlMs : Math.min(this.#ttlMs, Math.max(0, ttlMs));
    this.delete(key);
    const bytes = this.#sizeOf(value);
    if (bytes > this.#maxBytes) return;
    this.#entries.set(key, { value, expires: this.#clock.now() + ttl, bytes });
    this.#bytes += bytes;
    while (this.#entries.size > this.#max || this.#bytes > this.#maxBytes) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.delete(oldest);
    }
  }

  delete(key: string): void {
    const hit = this.#entries.get(key);
    if (hit === undefined) return;
    this.#bytes -= hit.bytes;
    this.#entries.delete(key);
  }

  deletePrefix(prefix: string): void {
    for (const key of this.#entries.keys()) if (key.startsWith(prefix)) this.delete(key);
  }

  get size(): number {
    return this.#entries.size;
  }

  get bytes(): number {
    return this.#bytes;
  }
}
