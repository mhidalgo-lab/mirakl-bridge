// SPDX-License-Identifier: Apache-2.0
// Browser sessions of the panel (ADR-0022). The cookie holds `<session id>.<secret>` (32 random bytes, base64url); the
// database holds only the SHA-256 of the secret. A sign-in always makes a new session (never reuses a cookie the
// browser sent), at most 20 live sessions per person are kept, idle and absolute limits come from the environment.
// The role is NOT in the session: every request reads the person's row, so a role change or a disable takes effect at
// once. CSRF tokens are derived from the secret (HMAC-SHA256 of "csrf"): only this session's pages carry one.
import type { Random } from '@mirakl-bridge/core';
import type {
  IdentityProviderId,
  IdentityRecord,
  NewAuditRecord,
  SessionRecord,
  Storage,
  UserRecord,
} from '@mirakl-bridge/storage';
import { toBase64Url } from '../base64url.ts';
import { hashToken, timingSafeEqualHex } from '../tokens.ts';

/** Cookie name on https (`__Host-`: Secure, `Path=/`, no `Domain`, so no sibling host can set or read it). */
export const SESSION_COOKIE = '__Host-mb_session';
/** Cookie name on an http loopback public URL (browsers refuse `__Host-` without Secure). */
export const INSECURE_SESSION_COOKIE = 'mb_session';
/** A sign-in counts as recent for this long: sensitive actions ask for a new one after it. */
export const RECENT_AUTH_WINDOW_MS: number = 10 * 60_000;
/** Live sessions a person may hold: the next sign-in ends the oldest. */
export const MAX_SESSIONS_PER_USER = 20;

const ID_RE = /^ses_[a-z2-7]{26}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const enc = new TextEncoder();

export interface SessionLimits {
  readonly idleMs: number;
  readonly maxMs: number;
}

export function cookieNameFor(secure: boolean): string {
  return secure ? SESSION_COOKIE : INSECURE_SESSION_COOKIE;
}

/** Splits a cookie value into session id and secret, or null when it is not one (no storage read to refuse it). */
export function parseSessionCookie(value: string | undefined): { id: string; secret: string } | null {
  if (value === undefined || value.length > 100) return null;
  const dot = value.indexOf('.');
  if (dot <= 0) return null;
  const id = value.slice(0, dot);
  const secret = value.slice(dot + 1);
  return ID_RE.test(id) && SECRET_RE.test(secret) ? { id, secret } : null;
}

/** HMAC-SHA256(secret, "csrf"), base64url. */
export async function csrfTokenFor(secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return toBase64Url(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode('csrf'))));
}

/** Constant-time comparison of a presented token with the one derived from `secret`. */
export async function csrfMatches(secret: string, presented: string | null | undefined): Promise<boolean> {
  if (typeof presented !== 'string' || presented.length !== 43) return false;
  return timingSafeEqualHex(await csrfTokenFor(secret), presented);
}

/** Whether a sign-in at `authenticatedAt` is still recent at `now` (the boundary is exclusive). */
export const isRecentAuth = (authenticatedAt: number, now: number): boolean =>
  now >= authenticatedAt && now - authenticatedAt < RECENT_AUTH_WINDOW_MS;

export interface IssuedSession {
  readonly record: SessionRecord;
  /** The cookie value: shown to the browser once, never stored. */
  readonly cookieValue: string;
  readonly csrf: string;
}

/**
 * Makes a session for a signed-in person. Always a new row and a new secret: a cookie the browser already holds is
 * never reused (no fixation); the caller ends the session of the old cookie, if any. Undefined when the person is
 * disabled or the identity is not theirs (nothing is written).
 */
export async function issueSession(
  storage: Storage,
  input: {
    readonly user: Pick<UserRecord, 'id'>;
    readonly identity: Pick<IdentityRecord, 'id' | 'provider'>;
    readonly authenticatedAt: number;
    readonly now: number;
    readonly limits: SessionLimits;
    readonly random: Random;
    readonly audit?: NewAuditRecord;
  },
): Promise<IssuedSession | undefined> {
  const secret = toBase64Url(input.random.bytes(32));
  const record = await storage.sessions.create(
    {
      userId: input.user.id,
      identityId: input.identity.id,
      provider: input.identity.provider,
      secretHash: await hashToken(secret),
      authenticatedAt: Math.min(input.authenticatedAt, input.now),
      expiresAt: input.now + input.limits.maxMs,
    },
    input.now,
    { maxPerUser: MAX_SESSIONS_PER_USER, ...(input.audit === undefined ? {} : { audit: input.audit }) },
  );
  if (record === undefined) return undefined;
  return { record, cookieValue: `${record.id}.${secret}`, csrf: await csrfTokenFor(secret) };
}

export type SessionFailure = 'malformed' | 'unknown' | 'expired' | 'idle' | 'user-unavailable';

export type SessionLookup =
  | {
      readonly ok: true;
      readonly session: SessionRecord;
      readonly user: UserRecord;
      readonly secret: string;
      readonly csrf: string;
    }
  | { readonly ok: false; readonly reason: SessionFailure };

/**
 * Finds the live session of a cookie value: the secret's hash must match (constant time), the absolute and idle
 * limits must hold (a dead row is deleted), and the person must exist and be enabled. Touches `last_seen_at`
 * (at most once a minute).
 */
export async function loadSession(
  storage: Storage,
  cookieValue: string | undefined,
  now: number,
  limits: SessionLimits,
): Promise<SessionLookup> {
  const parsed = parseSessionCookie(cookieValue);
  if (parsed === null) return { ok: false, reason: 'malformed' };
  const session = await storage.sessions.get(parsed.id);
  if (session === undefined) return { ok: false, reason: 'unknown' };
  if (!timingSafeEqualHex(session.secretHash, await hashToken(parsed.secret)))
    return { ok: false, reason: 'unknown' };
  if (now >= session.expiresAt) {
    await storage.sessions.delete(session.id).catch(() => undefined);
    return { ok: false, reason: 'expired' };
  }
  if (now - session.lastSeenAt >= limits.idleMs) {
    await storage.sessions.delete(session.id).catch(() => undefined);
    return { ok: false, reason: 'idle' };
  }
  const user = await storage.users.get(session.userId);
  if (user === undefined || user.disabledAt !== undefined) return { ok: false, reason: 'user-unavailable' };
  await storage.sessions.touch(session.id, now);
  return { ok: true, session, user, secret: parsed.secret, csrf: await csrfTokenFor(parsed.secret) };
}

export type { IdentityProviderId };
