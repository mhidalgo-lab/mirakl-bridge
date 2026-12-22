// SPDX-License-Identifier: Apache-2.0
import type { Limiter, LimiterSource } from '../context.ts';
import { throwIfStopped, timeLimitError } from './read.ts';

/** Default upstream calls in flight per credential (ADR-0009). */
export const DEFAULT_CONCURRENCY = 3;
export const MAX_CONCURRENCY = 25;

/** FIFO counting semaphore. */
export function createSemaphoreLimiter(max: number = DEFAULT_CONCURRENCY): Limiter {
  if (!Number.isInteger(max) || max < 1 || max > MAX_CONCURRENCY) {
    throw new RangeError(`Concurrency must be an integer between 1 and ${MAX_CONCURRENCY}.`);
  }
  let active = 0;
  const waiting: Array<() => void> = [];
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else active--;
  };
  return {
    async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      throwIfStopped(signal);
      if (active < max) active++;
      else
        await new Promise<void>((resolve, reject) => {
          const turn = () => {
            signal?.removeEventListener('abort', leave);
            resolve();
          };
          // Leaves the queue: the slot goes to the next caller.
          const leave = () => {
            waiting.splice(waiting.indexOf(turn), 1);
            reject(timeLimitError());
          };
          waiting.push(turn);
          signal?.addEventListener('abort', leave, { once: true });
        });
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}

/** Most limiters the pool keeps. Idle ones beyond it are dropped, least recently used first. */
export const MAX_POOLED_LIMITERS = 1_000;

interface Pooled {
  readonly limiter: Limiter;
  /** Tasks running or waiting: a limiter with work in flight is never evicted. */
  readonly active: () => number;
}

function pooledLimiter(max: number): Pooled {
  const inner = createSemaphoreLimiter(max);
  let active = 0;
  return {
    active: () => active,
    limiter: {
      async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
        active++;
        try {
          return await inner.run(task, signal);
        } finally {
          active--;
        }
      },
    },
  };
}

/**
 * One limiter per credential id. The host owns the pool for the life of the process; core keeps no module state.
 * It holds counters only, never request data. The pool is bounded (`maxEntries`): when it is over the cap, idle
 * limiters are evicted, least recently used first. An evicted credential simply gets a fresh limiter next time.
 */
export class LimiterPool implements LimiterSource {
  readonly #limiters = new Map<string, Pooled>();
  readonly #max: number;
  readonly #maxEntries: number;

  constructor(max: number = DEFAULT_CONCURRENCY, maxEntries: number = MAX_POOLED_LIMITERS) {
    createSemaphoreLimiter(max); // validate early
    if (!Number.isInteger(maxEntries) || maxEntries < 1)
      throw new RangeError('maxEntries must be 1 or more.');
    this.#max = max;
    this.#maxEntries = maxEntries;
  }

  /** Limiters currently kept (tests, diagnostics). */
  get size(): number {
    return this.#limiters.size;
  }

  for(credentialId: string): Limiter {
    let entry = this.#limiters.get(credentialId);
    // Most recently used goes last.
    if (entry) this.#limiters.delete(credentialId);
    else entry = pooledLimiter(this.#max);
    this.#limiters.set(credentialId, entry);
    this.#evict();
    return entry.limiter;
  }

  #evict(): void {
    for (const [id, entry] of this.#limiters) {
      if (this.#limiters.size <= this.#maxEntries) return;
      if (entry.active() === 0) this.#limiters.delete(id);
    }
  }
}

const UNQUEUED: Limiter = Object.freeze({ run: <T>(task: () => Promise<T>): Promise<T> => task() });

/**
 * Limiters that never queue: every task runs at once. For hosts where one request must not wait on a promise another
 * request resolves (Workers, L-201); there the per-credential cap is kept by the shared gate's leases in storage.
 */
export const UNQUEUED_LIMITERS: LimiterSource = Object.freeze({
  for: (): Limiter => UNQUEUED,
});
