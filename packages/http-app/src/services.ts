// SPDX-License-Identifier: Apache-2.0
// Process-lifetime services shared by every request of one app instance, and the fresh, frozen ToolContext of one
// tool call (or one credential probe). Shared state holds counters and completed cache values only, never request data
// (AGENTS.md rule 3, L-201). Limits that must hold across processes go through the storage-backed upstream gate (P2-07).
import {
  type Connection,
  ConnectionSet,
  createBudget,
  createUpstreamGate,
  ErrorCode,
  isMbError,
  LimiterPool,
  MbError,
  newRequestId,
  noRedirects,
  QueryCache,
  type QuotaStatus,
  type SharedServices,
  type ToolContext,
  TtlCache,
  UNQUEUED_LIMITERS,
  type UpstreamGate,
  type WriteApprovals,
} from '@mirakl-bridge/core';
import type { AppDeps } from './deps.ts';

/**
 * A Worker isolate has 128 MiB for every request it serves, and a body of small values parses into many times its bytes
 * (docs/reference/performance.md, "Memory"). With the default 4 MiB response cap a Worker's reports read one at a time.
 */
const WORKER_READ_AHEAD_BYTES = 6 * 1024 * 1024;

/** Built once per app (per process on Node; per isolate on Workers). */
export function createSharedServices(deps: AppDeps): SharedServices {
  return {
    fetch: noRedirects(deps.fetch),
    ...(deps.config.cache === true
      ? {
          queryCache: new QueryCache({
            clock: deps.clock,
            ...(deps.sharedCache === undefined ? {} : { shared: deps.sharedCache }),
          }),
        }
      : {}),
    limiters:
      deps.queueAcrossRequests === false ? UNQUEUED_LIMITERS : new LimiterPool(deps.config.concurrency),
    // One slot of the shared limit is always left to other calls: a report never holds a whole credential (P9-03).
    callConcurrency: Math.max(1, deps.config.concurrency - 1),
    ...(deps.queueAcrossRequests === false ? { readAheadBytes: WORKER_READ_AHEAD_BYTES } : {}),
    metadataCache: new TtlCache<unknown>({ max: 500, ttlMs: 10 * 60_000, clock: deps.clock }),
    tokenCache: new TtlCache<string>({ max: 200, ttlMs: 60 * 60_000, clock: deps.clock }),
    upstreamGate: failClosed(
      createUpstreamGate(
        deps.gateStore ?? deps.storage.limits,
        { ...deps.gate, concurrency: deps.config.concurrency },
        deps.clock,
      ),
      deps,
    ),
  };
}

/** Pause suggested to a caller when the shared limits could not be checked. */
const STORAGE_RETRY_MS = 5_000;

/**
 * The shared limits live in storage. When storage fails while a request asks the gate for permission, the request is
 * refused (fail closed) with MB_RATE_LIMITED and a short retry time, not turned into an internal error: nothing is
 * sent to Mirakl without the shared limits being checked. The failure itself is logged, without request data.
 * (`backoff` is already best effort inside the gate.)
 */
function failClosed(gate: UpstreamGate, deps: AppDeps): UpstreamGate {
  return {
    async enter(credentialId, operationCode, callerKey, signal) {
      try {
        return await gate.enter(credentialId, operationCode, callerKey, signal);
      } catch (error) {
        if (isMbError(error)) throw error;
        deps.logger.error('shared limits unavailable: refusing the upstream request', { error });
        throw new MbError(
          ErrorCode.RateLimited,
          'This server could not check its shared request limits, so it held the request back.',
          {
            hint: 'Try again in a few seconds. If it keeps happening, tell the administrator of this server.',
            details: { limit: 'unavailable', retryAfterMs: STORAGE_RETRY_MS },
            localDetails: true,
          },
        );
      }
    },
    backoff: (credentialId, operationCode, retryAfterMs) =>
      gate.backoff(credentialId, operationCode, retryAfterMs),
  };
}

/**
 * A context for one call on the given connections. `grantedTools` is filled in by `buildMcpServer` for tool calls;
 * callers outside a tool (the credential probe) pass none, which makes composites fail closed.
 */
export function toolContext(
  deps: AppDeps,
  services: SharedServices,
  connections: readonly Connection[],
  options: {
    readonly requestId?: string;
    readonly signal?: AbortSignal;
    readonly callerKey?: string;
    readonly writes?: WriteApprovals;
    readonly quota?: readonly QuotaStatus[];
  } = {},
): ToolContext {
  return {
    requestId: options.requestId ?? newRequestId(deps.random),
    clock: deps.clock,
    random: deps.random,
    logger: deps.logger,
    budget: createBudget(deps.config.limits.callBudget),
    limits: deps.config.limits,
    connections: new ConnectionSet(connections),
    services,
    grantedTools: [],
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.callerKey === undefined ? {} : { callerKey: options.callerKey }),
    ...(options.writes === undefined ? {} : { writes: options.writes }),
    ...(options.quota === undefined ? {} : { quota: options.quota }),
    ...(deps.endpointOverride === undefined ? {} : { endpointOverride: deps.endpointOverride }),
  };
}
