// SPDX-License-Identifier: Apache-2.0
// The shared upstream gate (P2-07, ADR-0018). Mirakl's call-frequency limits are per API and shared by everyone who
// uses one credential, so on a team server the limits cannot live in one process: a host with a shared store plugs
// this gate into `SharedServices.upstreamGate` and every process of the server obeys the same three rules:
//   cc:<credentialId>             at most N requests in flight (a lease with an expiry, so a crashed holder frees it);
//   op:<credentialId>:<code>      at most M requests per window for one operation code (fixed window);
//   uc:<credentialId>:<caller>:<code>  a fair share of that window for one caller (`share`, default half), so one
//                                 person cannot use up what a whole team shares; only when the caller is known;
//   bo:<credentialId>             a pause after an upstream 429. The whole credential pauses, not only the operation
//                                 that was refused: Mirakl does not say which limit was hit, a pause costs little, and
//                                 hammering another API of a credential that was just refused invites a longer ban.
// Core does not depend on the storage package: `GateStore` repeats the shape of its `LimitStore` structurally.
import type { Clock, UpstreamGate } from '../context.ts';
import { ErrorCode, MbError } from '../errors.ts';
import { DEFAULT_CONCURRENCY, MAX_CONCURRENCY } from './limiter.ts';
import { throwIfStopped, waitUnlessStopped } from './read.ts';

export interface GateWindowHit {
  readonly allowed: boolean;
  readonly count: number;
  readonly resetAt: number;
}

export interface GateLease {
  readonly acquired: boolean;
  readonly leaseId?: string;
  readonly held: number;
}

/** Structurally the storage package's `LimitStore`. */
export interface GateStore {
  hit(key: string, limit: number, windowMs: number, now: number): Promise<GateWindowHit>;
  acquire(key: string, max: number, ttlMs: number, now: number): Promise<GateLease>;
  release(key: string, leaseId: string): Promise<void>;
  setBackoff(key: string, until: number): Promise<void>;
  backoffUntil(key: string, now: number): Promise<number | undefined>;
  /**
   * A store for one credential's keys, when state is kept per credential (the Worker's exact limiter, P3-11). The gate
   * asks for it with the real credential id, so nothing has to parse a key to find its credential (ids may contain
   * colons). Absent: the store serves every key itself.
   */
  forCredential?(credentialId: string): GateStore;
}

export interface OperationPacing {
  readonly requests: number;
  readonly windowMs: number;
}

export interface GatePolicy {
  /** Requests in flight per credential across all processes. Default 3, at most 25 (same as `MB_CONCURRENCY`). */
  readonly concurrency?: number;
  /** Requests per window for one operation code of one credential. Default {@link DEFAULT_PACING}. */
  readonly pacing?: OperationPacing;
  /**
   * Fraction of an operation's window (`ceil(requests x share)`, at least 1) one caller may use of one credential.
   * Default 0.5; between 0 (exclusive) and 1. Applies only when the caller is known (`enter`'s `callerKey`).
   */
  readonly share?: number;
  /** Exceptions to `pacing`, by operation code (for APIs a deployment knows to be stricter). */
  readonly operationPacing?: Readonly<Record<string, OperationPacing>>;
  /** Lease expiry. Must be longer than one request can take (the request timeout, at most 60 s). Default 90 s. */
  readonly leaseTtlMs?: number;
  /** How long `enter` may wait for a lease, a window or a pause before it refuses. Default 3 s, at most 10 s. */
  readonly maxWaitMs?: number;
  /** Pause after a 429 without `Retry-After`. Default 2 s, at most 10 s. A real `Retry-After` is kept up to 120 s. */
  readonly defaultBackoffMs?: number;
  /** Time between checks while waiting for a lease. Default 100 ms. */
  readonly pollMs?: number;
  /** Injected for tests; default is a timer. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * Mirakl publishes call-frequency limits per API but docs/RESEARCH.md has no figure (limits differ per API and per
 * instance, **to-verify**), so this is a conservative default of our own: one request per second sustained per
 * operation code and credential, in a 60 s window. Hosts tighten it per operation with `operationPacing`.
 */
export const DEFAULT_PACING: OperationPacing = Object.freeze({ requests: 60, windowMs: 60_000 });
export const DEFAULT_LEASE_TTL_MS = 90_000;
export const DEFAULT_GATE_WAIT_MS = 3_000;
/** Same cap as ADR-0009's `Retry-After` handling. */
export const MAX_GATE_WAIT_MS = 10_000;
export const DEFAULT_GATE_BACKOFF_MS = 2_000;
export const DEFAULT_GATE_SHARE = 0.5;
/** Longest pause stored after an upstream 429 (a real `Retry-After`); `enter` still never waits past `maxWaitMs`. */
export const MAX_GATE_BACKOFF_MS = 120_000;
const DEFAULT_POLL_MS = 100;
/** What to tell a caller when a lease is the limit: leases free up as soon as another request ends. */
const LEASE_RETRY_HINT_MS = 1_000;

const sleepTimer = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function positiveInt(name: string, value: number, max: number): number {
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw new RangeError(`${name} must be a whole number between 1 and ${max}.`);
  return value;
}

const seconds = (ms: number) => Math.max(1, Math.ceil(ms / 1000));

function refusal(
  what: string,
  limit: 'concurrency' | 'pacing' | 'share' | 'backoff',
  retryAfterMs: number,
): MbError {
  return new MbError(ErrorCode.RateLimited, `This server is holding back requests: ${what}.`, {
    hint: `Try again in about ${seconds(retryAfterMs)} s. The limit is shared by everyone who uses this Mirakl credential.`,
    details: { limit, retryAfterMs: Math.max(0, Math.round(retryAfterMs)) },
    localDetails: true,
  });
}

export function createUpstreamGate(rootStore: GateStore, policy: GatePolicy, clock: Clock): UpstreamGate {
  const concurrency = positiveInt(
    'Gate concurrency',
    policy.concurrency ?? DEFAULT_CONCURRENCY,
    MAX_CONCURRENCY,
  );
  const defaultPacing = policy.pacing ?? DEFAULT_PACING;
  const check = (p: OperationPacing) => {
    positiveInt('Gate pacing requests', p.requests, 100_000);
    positiveInt('Gate pacing window', p.windowMs, 3_600_000);
  };
  check(defaultPacing);
  for (const p of Object.values(policy.operationPacing ?? {})) check(p);
  const share = policy.share ?? DEFAULT_GATE_SHARE;
  if (!(share > 0 && share <= 1)) throw new RangeError('Gate share must be above 0 and at most 1.');
  const leaseTtlMs = positiveInt('Gate lease TTL', policy.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS, 3_600_000);
  const maxWaitMs = positiveInt(
    'Gate maximum wait',
    policy.maxWaitMs ?? DEFAULT_GATE_WAIT_MS,
    MAX_GATE_WAIT_MS,
  );
  const defaultBackoffMs = positiveInt(
    'Gate default back-off',
    policy.defaultBackoffMs ?? DEFAULT_GATE_BACKOFF_MS,
    MAX_GATE_WAIT_MS,
  );
  const pollMs = positiveInt('Gate poll interval', policy.pollMs ?? DEFAULT_POLL_MS, MAX_GATE_WAIT_MS);
  const sleep = policy.sleep ?? sleepTimer;

  return {
    async enter(credentialId, operationCode, callerKey, signal) {
      const pause = (ms: number) => waitUnlessStopped(sleep, ms, signal);
      const store = rootStore.forCredential?.(credentialId) ?? rootStore;
      const pacing = policy.operationPacing?.[operationCode] ?? defaultPacing;
      const deadline = clock.now() + maxWaitMs;
      const ccKey = `cc:${credentialId}`;
      const opKey = `op:${credentialId}:${operationCode}`;
      const boKey = `bo:${credentialId}`;
      const callerLimit = Math.max(1, Math.ceil(pacing.requests * share));
      const callerCounted = callerKey === undefined; // nothing to count without a caller
      let counted = callerCounted;
      // Each pass either returns, refuses, or sleeps a positive time, so the loop ends at the deadline; the pass cap
      // only protects against a clock that never moves.
      for (let pass = 0; pass < 10_000; pass++) {
        throwIfStopped(signal);
        const now = clock.now();
        const pausedUntil = await store.backoffUntil(boKey, now);
        if (pausedUntil !== undefined && pausedUntil > now) {
          const wait = pausedUntil - now;
          if (pausedUntil > deadline)
            throw refusal(
              'Mirakl recently rate limited this credential and the pause has not ended',
              'backoff',
              wait,
            );
          await pause(Math.min(wait, maxWaitMs));
          continue;
        }
        const lease = await store.acquire(ccKey, concurrency, leaseTtlMs, now);
        if (!lease.acquired || lease.leaseId === undefined) {
          if (now + pollMs > deadline)
            throw refusal(
              `the shared limit of ${concurrency} simultaneous requests on this credential is reached`,
              'concurrency',
              LEASE_RETRY_HINT_MS,
            );
          await pause(pollMs);
          continue;
        }
        const leaseId = lease.leaseId;
        const give = async () => {
          try {
            await store.release(ccKey, leaseId);
          } catch {
            // Best effort: the lease expires by itself.
          }
        };
        let hit: GateWindowHit;
        try {
          if (!counted) {
            // A caller's own slot first: a refusal here costs the shared window nothing. Counted once per call.
            const mine = await store.hit(
              `uc:${credentialId}:${callerKey}:${operationCode}`,
              callerLimit,
              pacing.windowMs,
              now,
            );
            if (!mine.allowed) {
              await give();
              const wait = Math.max(1, mine.resetAt - now);
              if (mine.resetAt > deadline)
                throw refusal(
                  `your share of the ${operationCode} requests on this credential (${callerLimit} of ${pacing.requests} per ${seconds(pacing.windowMs)} s) is used up`,
                  'share',
                  wait,
                );
              await pause(Math.min(wait, maxWaitMs));
              continue;
            }
            counted = true;
          }
          hit = await store.hit(opKey, pacing.requests, pacing.windowMs, now);
        } catch (error) {
          await give();
          throw error;
        }
        if (!hit.allowed) {
          await give();
          const wait = Math.max(1, hit.resetAt - now);
          if (hit.resetAt > deadline)
            throw refusal(
              `the shared limit for ${operationCode} requests on this credential (${pacing.requests} per ${seconds(pacing.windowMs)} s) is reached`,
              'pacing',
              wait,
            );
          await pause(Math.min(wait, maxWaitMs));
          continue;
        }
        let released = false;
        return async () => {
          if (released) return;
          released = true;
          await give();
        };
      }
      throw refusal('the shared limits did not free up in time', 'concurrency', LEASE_RETRY_HINT_MS);
    },

    async backoff(credentialId, _operationCode, retryAfterMs) {
      const store = rootStore.forCredential?.(credentialId) ?? rootStore;
      const wait = Math.min(MAX_GATE_BACKOFF_MS, Math.max(0, retryAfterMs ?? defaultBackoffMs));
      if (wait === 0) return;
      try {
        await store.setBackoff(`bo:${credentialId}`, clock.now() + wait);
      } catch {
        // Best effort: this caller still honours Retry-After itself.
      }
    },
  };
}

/** An in-memory store, for tests and single-process hosts. Same semantics as the SQL store. */
export function memoryGateStore(clock: Clock): GateStore {
  const windows = new Map<string, { start: number; count: number }>();
  const leases = new Map<string, Map<string, number>>();
  const pauses = new Map<string, number>();
  let counter = 0;
  return {
    async hit(key, limit, windowMs, now) {
      let w = windows.get(key);
      if (w === undefined || now >= w.start + windowMs) {
        w = { start: now, count: 0 };
        windows.set(key, w);
      }
      const resetAt = w.start + windowMs;
      if (w.count >= limit) return { allowed: false, count: w.count, resetAt };
      w.count++;
      return { allowed: true, count: w.count, resetAt };
    },
    async acquire(key, max, ttlMs, now) {
      let held = leases.get(key);
      if (held === undefined) {
        held = new Map();
        leases.set(key, held);
      }
      for (const [id, expires] of held) if (expires <= now) held.delete(id);
      if (held.size >= max) return { acquired: false, held: held.size };
      const leaseId = `lease-${++counter}-${clock.now()}`;
      held.set(leaseId, now + ttlMs);
      return { acquired: true, leaseId, held: held.size };
    },
    async release(key, leaseId) {
      leases.get(key)?.delete(leaseId);
    },
    async setBackoff(key, until) {
      if (until > (pauses.get(key) ?? 0)) pauses.set(key, until);
    },
    async backoffUntil(key, now) {
      const until = pauses.get(key);
      return until !== undefined && until > now ? until : undefined;
    },
  };
}
