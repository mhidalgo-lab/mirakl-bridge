// SPDX-License-Identifier: Apache-2.0
// The optional exact limiter (P3-11, ADR-0020): one Durable Object per Mirakl credential keeps that credential's gate
// state (concurrency leases, operation pacing windows, per-person shares, back-off) instead of D1. A Durable Object runs
// one request at a time, so every decision is exact and needs no write to the shared database. It is the same limit
// code as the D1 path (`createLimitStore`) over the object's own SQLite, so the two cannot drift apart.
//
// Off unless the Worker has the `LIMITER` binding. The per-person and per-device limits and the authentication-failure
// limit do not move: they are not per credential and stay in D1.
import { DurableObject, type DurableObjectState } from 'cloudflare:workers';
import type { GateLease, GateStore, GateWindowHit } from '@mirakl-bridge/core';
import {
  createLimitStore,
  LIMIT_TABLES,
  newId,
  type SqlDriver,
  type SqlStatement,
} from '@mirakl-bridge/storage';

export const LIMITER_BINDING = 'LIMITER';

/** Expired rows are swept once in this many calls (the object's tables stay small: one credential's keys). */
const SWEEP_EVERY = 500;
const SWEEP_ROWS = 500;

/** A `SqlDriver` over the synchronous SQLite of a Durable Object. */
function objectDriver(state: DurableObjectState): SqlDriver {
  const sql = state.storage.sql;
  const run = (s: SqlStatement): { changes: number } => {
    sql.exec(s.sql, ...(s.params ?? [])).toArray();
    const n = sql.exec('SELECT changes() AS n').toArray()[0]?.['n'];
    return { changes: Number(n ?? 0) };
  };
  return {
    async all(s) {
      return sql.exec(s.sql, ...(s.params ?? [])).toArray() as never;
    },
    async run(s) {
      return run(s);
    },
    async batch(statements) {
      return state.storage.transactionSync(() => statements.map(run));
    },
    async close() {},
  };
}

/** One credential's gate state. Methods are called over RPC by the Worker (`durableGateStore`). */
export class CredentialLimiter extends DurableObject {
  readonly #store: ReturnType<typeof createLimitStore>;
  #calls = 0;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    const driver = objectDriver(ctx);
    for (const statement of LIMIT_TABLES) ctx.storage.sql.exec(statement);
    this.#store = createLimitStore(driver, newId);
  }

  async #sweep(now: number): Promise<void> {
    if (++this.#calls % SWEEP_EVERY === 0) await this.#store.purge(now, SWEEP_ROWS);
  }

  async hit(key: string, limit: number, windowMs: number, now: number): Promise<GateWindowHit> {
    await this.#sweep(now);
    return this.#store.hit(key, limit, windowMs, now);
  }
  acquire(key: string, max: number, ttlMs: number, now: number): Promise<GateLease> {
    return this.#store.acquire(key, max, ttlMs, now);
  }
  release(key: string, leaseId: string): Promise<void> {
    return this.#store.release(key, leaseId);
  }
  setBackoff(key: string, until: number): Promise<void> {
    return this.#store.setBackoff(key, until);
  }
  backoffUntil(key: string, now: number): Promise<number | undefined> {
    return this.#store.backoffUntil(key, now);
  }
}

/** What the Worker calls on a stub: the object's RPC methods. */
export type LimiterStub = Pick<
  CredentialLimiter,
  'hit' | 'acquire' | 'release' | 'setBackoff' | 'backoffUntil'
>;

/** The `LIMITER` binding. */
export interface LimiterNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): LimiterStub;
}

export function isLimiterNamespace(value: unknown): value is LimiterNamespace {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { idFromName?: unknown }).idFromName === 'function' &&
    typeof (value as { get?: unknown }).get === 'function'
  );
}

/**
 * The upstream gate's store, on one Durable Object per credential. The gate asks for `forCredential(id)` with the real
 * credential id (ids such as `pt:<workspace>:<user>` contain colons, so nothing is parsed out of keys); the unscoped
 * store refuses, so a key can never reach a shared or wrong object. Errors reach the gate, which fails closed.
 */
export function durableGateStore(namespace: LimiterNamespace): GateStore {
  const bound = (credentialId: string): GateStore => {
    if (credentialId === '') throw new Error('limiter: empty credential id');
    const stub = namespace.get(namespace.idFromName(credentialId));
    return {
      hit: (key, limit, windowMs, now) => stub.hit(key, limit, windowMs, now),
      acquire: (key, max, ttlMs, now) => stub.acquire(key, max, ttlMs, now),
      release: (key, leaseId) => stub.release(key, leaseId),
      setBackoff: (key, until) => stub.setBackoff(key, until),
      backoffUntil: (key, now) => stub.backoffUntil(key, now),
    };
  };
  const unscoped = (): never => {
    throw new Error('limiter: a credential id is required');
  };
  return {
    hit: unscoped,
    acquire: unscoped,
    release: unscoped,
    setBackoff: unscoped,
    backoffUntil: unscoped,
    forCredential: bound,
  };
}
