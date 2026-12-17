// SPDX-License-Identifier: Apache-2.0
// Abuse controls of the unauthenticated OAuth endpoints (ADR-0023, P5-06). Counters live in the shared limit store under
// keys that hold an HMAC of the address bucket, never the address. A refusal leaves at most one `oauth.refused` audit
// row per kind and address bucket and minute, with ids and our own codes only.
import { limitKeyFor } from '@mirakl-bridge/auth';
import type { AppDeps } from '../deps.ts';
import { clientBucket } from '../security.ts';
import { OAuthAudit } from './settings.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const OAUTH_LIMITS = {
  /** Registrations per client address per hour. */
  registerPerHour: 10,
  /** Authorization requests per client address and per session per minute. */
  authorizePerMinute: 60,
  /** Token and revocation requests per client address per minute (shared). */
  tokenPerAddressPerMinute: 120,
  /**
   * Token and revocation requests per client (row id) and address bucket per minute. A public client is "authenticated"
   * by its public id, so a counter shared by everyone would let a stranger lock every user of the client out; keyed by
   * address, an attacker only throttles themself. With no usable address all callers of a client share one counter.
   */
  tokenPerClientPerMinute: 60,
  /** Client metadata documents fetched per client host per minute. */
  cimdPerHostPerMinute: 20,
  /** Metadata documents fetched for client ids not stored yet, per panel session per 10 minutes. */
  cimdNewPerSessionPer10Minutes: 10,
} as const;

export const WINDOWS = { minute: MINUTE, tenMinutes: 10 * MINUTE, hour: HOUR } as const;

export type Hit =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterSeconds: number };

/** Counts one hit on `<ns>:<hmac(value)>`. */
export async function hit(
  deps: AppDeps,
  ns: string,
  value: string,
  limit: number,
  windowMs: number,
  now: number,
): Promise<Hit> {
  const key = await limitKeyFor(deps.keyring, ns, value);
  const r = await deps.storage.limits.hit(key, limit, windowMs, now);
  return r.allowed
    ? { allowed: true }
    : { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((r.resetAt - now) / 1000)) };
}

/** The address bucket of a request: undefined without a usable client address (see `clientBucket`). */
export const bucketOf = (deps: AppDeps, request: Request, env: unknown): string | undefined =>
  clientBucket(deps.clientAddress?.(request, env));

/**
 * One `oauth.refused` audit row per kind (`errorCode`) and address bucket and minute (one shared bucket when the
 * address is unknown). Never changes the answer: a failure here is logged and swallowed.
 */
export async function recordRefusal(
  deps: AppDeps,
  errorCode: string,
  bucket: string | undefined,
  now: number,
  requestId: string,
): Promise<void> {
  try {
    const once = await hit(deps, `oref-${errorCode}`, bucket ?? 'none', 1, MINUTE, now);
    if (once.allowed)
      await deps.storage.audit.append({
        at: now,
        kind: 'auth',
        action: OAuthAudit.refused,
        outcome: 'refused',
        errorCode,
        requestId,
      });
  } catch (error) {
    deps.logger.error('could not record an OAuth refusal', { requestId, error });
  }
}

// The authentication-failure limit of ADR-0018, shared with the MCP endpoint (`af:<bucket>`): guessing codes, verifiers,
// refresh tokens or client secrets gets an address blocked for the rest of the window on every endpoint that checks it.

/** Seconds until the address may try again, or undefined when it is not blocked (or has no usable address). */
export async function blockedFor(
  deps: AppDeps,
  bucket: string | undefined,
  now: number,
): Promise<number | undefined> {
  if (bucket === undefined) return undefined;
  const until = await deps.storage.limits.backoffUntil(`af:${bucket}`, now);
  return until === undefined || until <= now ? undefined : Math.max(1, Math.ceil((until - now) / 1000));
}

/** Counts one failed code, verifier, refresh-token or client-secret check. */
export async function recordFailure(
  deps: AppDeps,
  bucket: string | undefined,
  errorCode: string,
  now: number,
  requestId: string,
): Promise<void> {
  try {
    if (bucket !== undefined) {
      const key = `af:${bucket}`;
      const h = await deps.storage.limits.hit(key, deps.config.rateLimits.authFailuresPerMinute, MINUTE, now);
      if (!h.allowed) await deps.storage.limits.setBackoff(key, h.resetAt);
    }
  } catch (error) {
    deps.logger.error('could not count an OAuth failure', { requestId, error });
  }
  await recordRefusal(deps, errorCode, bucket, now, requestId);
}
