// SPDX-License-Identifier: Apache-2.0
import type { Clock } from './context.ts';

/**
 * A small LRU with a time-to-live, for metadata that is the same for every caller of a connection, and OAuth access tokens per credential.
 * A host owns one per process. Only completed values are stored: an in-flight request is never shared between calls.
 */
export class TtlCache<V> {
  readonly #entries = new Map<string, { value: V; expires: number }>();
  readonly #max: number;
  readonly #ttlMs: number;
  readonly #clock: Clock;

  constructor(options: { max: number; ttlMs: number; clock: Clock }) {
    this.#max = options.max;
    this.#ttlMs = options.ttlMs;
    this.#clock = options.clock;
  }

  get(key: string): V | undefined {
    const hit = this.#entries.get(key);
    if (hit === undefined) return undefined;
    if (hit.expires <= this.#clock.now()) {
      this.#entries.delete(key);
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
    this.#entries.delete(key);
    this.#entries.set(key, { value, expires: this.#clock.now() + ttl });
    while (this.#entries.size > this.#max) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
  }

  delete(key: string): void {
    this.#entries.delete(key);
  }

  get size(): number {
    return this.#entries.size;
  }
}
