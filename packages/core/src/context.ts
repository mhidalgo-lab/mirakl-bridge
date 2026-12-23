// SPDX-License-Identifier: Apache-2.0
// Everything a tool call may use, injected by the host (ADR-0004). Core never reads a global for request data: a
// fresh, frozen context is built for every call (THREAT_MODEL T6), so concurrent calls never see each other's state.

import type { TtlCache } from './cache.ts';
import { ErrorCode, MbError } from './errors.ts';
import type { ToolGrants } from './grants.ts';
import type { Logger } from './logger.ts';
import type { ConnectionSet } from './mirakl/connection.ts';
import type { FetchLike } from './outbound.ts';
import type { CallCache, QueryCache } from './query-cache.ts';
import type { UpstreamRecorder } from './telemetry/types.ts';
import type { WriteApprovals } from './writes/types.ts';

export interface Clock {
  now(): number;
}

export interface Random {
  bytes(n: number): Uint8Array;
}

export const systemClock: Clock = Object.freeze({ now: () => Date.now() });

export const webCryptoRandom: Random = Object.freeze({
  bytes: (n: number) => crypto.getRandomValues(new Uint8Array(n)),
});

export interface Limiter {
  /** `signal`: a call still waiting for a slot gives it up (with the time-limit error) when this fires. */
  run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

/** Where a call finds the in-process limiter of a credential (`LimiterPool`, or `UNQUEUED_LIMITERS` on Workers). */
export interface LimiterSource {
  for(credentialId: string): Limiter;
}

/** Limits, with units in the names. A host may tighten them; nothing raises them past the hard maximums. */
export interface Limits {
  /** Default rows per list call. */
  readonly defaultRows: number;
  /** Most rows a caller may ask for in one call (one upstream page). */
  readonly maxRows: number;
  /** Rows rendered in the text block. */
  readonly maxOutputRows: number;
  /** Upstream response cap, enforced while streaming, before parsing (ADR-0009). */
  readonly maxResponseBytes: number;
  /** Timeout of one upstream request, body included (ADR-0009). */
  readonly requestTimeoutMs: number;
  /** Upstream requests one tool call may make, retries included (ADR-0009). */
  readonly callBudget: number;
}

export const DEFAULT_LIMITS: Limits = Object.freeze({
  defaultRows: 20,
  maxRows: 100,
  maxOutputRows: 100,
  maxResponseBytes: 4 * 1024 * 1024,
  requestTimeoutMs: 20_000,
  callBudget: 20,
});

/** `maxRows` follows Mirakl's own page size limit (100 for offset-paginated APIs). */
export const HARD_LIMITS: Limits = Object.freeze({
  defaultRows: 100,
  maxRows: 100,
  maxOutputRows: 1_000,
  maxResponseBytes: 16 * 1024 * 1024,
  requestTimeoutMs: 60_000,
  callBudget: 100,
});

/** Per-call budget of upstream requests (ADR-0009). Every attempt, retries included, spends from it. */
export interface Budget {
  readonly limit: number;
  readonly used: number;
  readonly remaining: number;
  canSpend(n?: number): boolean;
  /** Spend `n` requests or throw MB_BUDGET_EXHAUSTED. */
  spend(n?: number, what?: string): void;
}

export function createBudget(limit: number): Budget {
  let used = 0;
  return {
    limit,
    get used() {
      return used;
    },
    get remaining() {
      return Math.max(0, limit - used);
    },
    canSpend: (n = 1) => used + n <= limit,
    spend(n = 1, what = 'an upstream request') {
      if (used + n > limit) {
        throw new MbError(
          ErrorCode.BudgetExhausted,
          `This call reached its limit of ${limit} upstream requests before ${what}.`,
          {
            hint: 'Ask a narrower question (fewer connections, fewer checks) or raise MB_CALL_BUDGET.',
            details: { limitRequests: limit, usedRequests: used },
            localDetails: true,
          },
        );
      }
      used += n;
    },
  };
}

/**
 * Limits shared across processes (team servers, P2-07). Absent on stdio: the in-process limiter is all there is.
 * `enter` waits (briefly) for permission to send one request and returns the release to call when it is done; it
 * refuses with MB_RATE_LIMITED when the wait would be too long. `backoff` records an upstream 429 so that every
 * caller of the credential pauses, not only the one that was refused.
 */
export interface UpstreamGate {
  /**
   * `callerKey` (optional) names who is asking, for a fair share of the credential's window among callers
   * (`ToolContext.callerKey`). Absent: only the per-credential limits apply.
   */
  enter(
    credentialId: string,
    operationCode: string,
    callerKey?: string,
    /** A wait ends with the time-limit error when this fires. */
    signal?: AbortSignal,
  ): Promise<() => Promise<void>>;
  backoff(credentialId: string, operationCode: string, retryAfterMs: number | undefined): Promise<void>;
}

/** Process-lifetime services a host owns and shares across calls. They hold counters and completed cached answers
 * keyed by credential, never request data. */
export interface SharedServices {
  readonly fetch: FetchLike;
  readonly limiters: LimiterSource;
  /** Reference data that is the same for every caller of a connection (locales, states), keyed by connection. */
  readonly metadataCache: TtlCache<unknown>;
  /** OAuth access tokens, keyed by credential id; completed tokens only (auth.ts). */
  readonly tokenCache: TtlCache<string>;
  /** The query cache (ADR-0025); absent: it is off (`MB_CACHE`). */
  readonly queryCache?: QueryCache;
  /** Limits shared with other processes; absent: only the in-process limiter applies. */
  readonly upstreamGate?: UpstreamGate;
  /**
   * Upstream requests one call may have in flight when they do not depend on each other (the host's per-credential
   * concurrency). Absent: one.
   */
  readonly callConcurrency?: number;
  /** Response bytes one call may hold by reading ahead; absent: `READ_AHEAD_BYTES`. */
  readonly readAheadBytes?: number;
}

/** What is left of one of the caller's quotas after this call was counted (ADR-0028). Numbers only. */
export interface QuotaStatus {
  readonly metric: 'calls' | 'upstream';
  readonly period: 'day' | 'month';
  readonly limit: number;
  readonly remaining: number;
  /** When the UTC period ends and the count starts again, epoch milliseconds. */
  readonly resetsAt: number;
}

export interface ToolContext {
  readonly requestId: string;
  readonly clock: Clock;
  readonly random: Random;
  readonly logger: Logger;
  readonly budget: Budget;
  readonly limits: Limits;
  /** The connections this caller may use; tools pick one by name (`connection` argument) or use the default. */
  readonly connections: ConnectionSet;
  readonly services: SharedServices;
  /** Names of the tools this caller holds; a composite may only read through these (fails closed when empty). */
  readonly grantedTools: readonly string[];
  /** The caller's composite tools and the tools the call budget hides, for `whoami` (P6-17). Absent: none known. */
  readonly grants?: ToolGrants;
  /** Who is calling, for the shared gate's fair share of a credential (a team server sets `u:<userId>`). Absent on stdio. */
  readonly callerKey?: string;
  /** Aborted when the host's time limit for this call is over: upstream requests, retries and waits stop. */
  readonly signal?: AbortSignal;
  /** Test-only upstream override (loopback only, checked by the host). */
  readonly endpointOverride?: string;
  /**
   * The host's write pipeline for this caller (ADR-0024). Absent: writes are off, and write tools refuse before any
   * request.
   */
  readonly writes?: WriteApprovals;
  /** Set by the MCP layer while the call is observed (ADR-0029): upstream requests are reported to it. */
  readonly telemetry?: UpstreamRecorder;
  /**
   * This call's cache state (ADR-0025). The query cache is used only by a call that has one, so that every answer
   * taken from it can be reported: credential probes and the write pipeline have none and always ask Mirakl.
   */
  readonly cacheUse?: CallCache;
  /** The host's quotas for this caller, for `whoami` (ADR-0028). Absent: none is set. */
  readonly quota?: readonly QuotaStatus[];
  /** What this client can show for an approval, filled by the MCP layer on every call (`whoami` reports it). */
  readonly clientElicitation?: { readonly form: boolean; readonly url: boolean };
}

export function freezeContext(ctx: ToolContext): ToolContext {
  return Object.freeze({ ...ctx, grantedTools: Object.freeze([...ctx.grantedTools]) });
}

/** A request id: 16 random hex characters. */
export function newRequestId(random: Random): string {
  return Array.from(random.bytes(8), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A UUID v4 for `X-Request-Id` headers. */
export function uuidV4(random: Random): string {
  const b = random.bytes(16);
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
