// SPDX-License-Identifier: Apache-2.0
// Sealed blobs of the OAuth flow (ADR-0023): the authorization request held in the consent form's hidden field, and the
// token pair kept for a concurrent refresh. AES-GCM under HKDF-derived keys (one `info` each), additional data binding
// the blob to its context, an expiry inside the plaintext. Text is `v<key version>.<iv>.<ciphertext>` (base64url);
// older master-key versions still open. Opening never throws: any failure is `undefined`.
import { fromBase64Url, toBase64Url } from '../base64url.ts';
import type { Keyring } from '../keyring.ts';
import { derivedKey } from './derive.ts';
import { OAUTH_REFRESH_GRACE_MS, OAUTH_REQUEST_TTL_MS } from './tokens.ts';

export const OAUTH_REQUEST_INFO = 'mirakl-bridge oauth-request v1';
export const OAUTH_GRACE_INFO = 'mirakl-bridge oauth-grace v1';

const MAX_SEALED_LENGTH = 8192;
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

async function seal(
  keyring: Keyring,
  info: string,
  context: string,
  payload: unknown,
  now: number,
  ttlMs: number,
): Promise<string> {
  const version = keyring.current.version;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = enc.encode(JSON.stringify({ exp: now + ttlMs, p: payload }));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: enc.encode(`${info}:${context}`) },
      await derivedKey(keyring, version, info, 'aes'),
      plain,
    ),
  );
  return `v${version}.${toBase64Url(iv)}.${toBase64Url(ct)}`;
}

async function open(
  keyring: Keyring,
  info: string,
  context: string,
  text: string | undefined,
  now: number,
): Promise<unknown> {
  if (typeof text !== 'string' || text.length > MAX_SEALED_LENGTH) return undefined;
  const m = /^v(\d{1,7})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22,})$/.exec(text);
  if (!m) return undefined;
  const iv = fromBase64Url(m[2] as string);
  const ct = fromBase64Url(m[3] as string);
  if (iv === undefined || ct === undefined || iv.length !== 12) return undefined;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: enc.encode(`${info}:${context}`) },
      await derivedKey(keyring, Number(m[1]), info, 'aes'),
      ct,
    );
    const v = JSON.parse(dec.decode(plain)) as { exp?: unknown; p?: unknown };
    if (typeof v.exp !== 'number' || now >= v.exp) return undefined;
    return v.p;
  } catch {
    return undefined;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Seals the parsed authorization request for the consent form; bound to the session, open for 10 minutes. */
export function sealAuthorizationRequest(
  keyring: Keyring,
  payload: Record<string, unknown>,
  sessionId: string,
  now: number,
): Promise<string> {
  return seal(keyring, OAUTH_REQUEST_INFO, sessionId, payload, now, OAUTH_REQUEST_TTL_MS);
}

export async function openAuthorizationRequest(
  keyring: Keyring,
  text: string | undefined,
  sessionId: string,
  now: number,
): Promise<Record<string, unknown> | undefined> {
  const p = await open(keyring, OAUTH_REQUEST_INFO, sessionId, text, now);
  return isRecord(p) ? p : undefined;
}

export interface GracePair {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly accessExpiresAt: number;
  readonly refreshExpiresAt: number;
}

/** Seals the new token pair onto the rotated refresh row; bound to the old token's hash, open for 30 seconds. */
export function sealGrace(
  keyring: Keyring,
  pair: GracePair,
  oldRefreshHash: string,
  now: number,
): Promise<string> {
  const { accessToken, refreshToken, accessExpiresAt, refreshExpiresAt } = pair;
  return seal(
    keyring,
    OAUTH_GRACE_INFO,
    oldRefreshHash,
    { accessToken, refreshToken, accessExpiresAt, refreshExpiresAt },
    now,
    OAUTH_REFRESH_GRACE_MS,
  );
}

export async function openGrace(
  keyring: Keyring,
  text: string | undefined,
  oldRefreshHash: string,
  now: number,
): Promise<GracePair | undefined> {
  const p = await open(keyring, OAUTH_GRACE_INFO, oldRefreshHash, text, now);
  if (!isRecord(p)) return undefined;
  const { accessToken, refreshToken, accessExpiresAt, refreshExpiresAt } = p;
  if (
    typeof accessToken !== 'string' ||
    typeof refreshToken !== 'string' ||
    typeof accessExpiresAt !== 'number' ||
    typeof refreshExpiresAt !== 'number'
  ) {
    return undefined;
  }
  return { accessToken, refreshToken, accessExpiresAt, refreshExpiresAt };
}
