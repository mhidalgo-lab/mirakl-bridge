// SPDX-License-Identifier: Apache-2.0
// The sealed cookies of the sign-in flow (ADR-0022): the state between the redirect to the provider and its callback
// (`__Host-mb_signin`) and the pending identity of `/auth/setup` (`__Host-mb_setup`). AES-GCM under a key derived with
// HKDF-SHA256 from the current master key (info `mirakl-bridge signin-state v1`), so an anonymous visitor causes no
// storage write and nothing recoverable sits in the database. Each cookie is bound to its purpose (additional data),
// expires in ten minutes, and is cleared by the route that consumes it; the provider's own one-time `code` and the
// guarded redemption statements make a replay useless. The text is `v<key version>.<iv>.<ciphertext>` in base64url.
import { fromBase64Url, toBase64Url } from '../base64url.ts';
import { deriveKeyFor, type Keyring } from '../keyring.ts';

export const SIGNIN_STATE_INFO: string = 'mirakl-bridge signin-state v1';
/** How long a started sign-in (or a pending setup) may take. */
export const SIGNIN_STATE_TTL_MS: number = 10 * 60_000;
export type StatePurpose = 'signin' | 'setup';

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });
const DERIVED = new WeakMap<Keyring, Map<number, CryptoKey>>();

async function stateKey(keyring: Keyring, version: number): Promise<CryptoKey> {
  let byVersion = DERIVED.get(keyring);
  if (byVersion === undefined) {
    byVersion = new Map();
    DERIVED.set(keyring, byVersion);
  }
  const have = byVersion.get(version);
  if (have !== undefined) return have;
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode(SIGNIN_STATE_INFO) },
    deriveKeyFor(keyring, version),
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  byVersion.set(version, key);
  return key;
}

const aad = (purpose: StatePurpose): Uint8Array<ArrayBuffer> => enc.encode(`${SIGNIN_STATE_INFO}:${purpose}`);

/** Seals `payload` (JSON-serialisable) for `purpose`; it opens until `now + ttlMs`. */
export async function sealState(
  keyring: Keyring,
  purpose: StatePurpose,
  payload: Record<string, unknown>,
  now: number,
  ttlMs: number = SIGNIN_STATE_TTL_MS,
): Promise<string> {
  const version = keyring.current.version;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = enc.encode(JSON.stringify({ exp: now + ttlMs, p: payload }));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad(purpose) },
      await stateKey(keyring, version),
      plain,
    ),
  );
  return `v${version}.${toBase64Url(iv)}.${toBase64Url(ct)}`;
}

/** The payload, or undefined for anything that is not a live, untampered cookie of this purpose. Never throws. */
export async function openState(
  keyring: Keyring,
  purpose: StatePurpose,
  text: string | undefined,
  now: number,
): Promise<Record<string, unknown> | undefined> {
  if (text === undefined || text.length > 4096) return undefined;
  const m = /^v(\d{1,7})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22,})$/.exec(text);
  if (!m) return undefined;
  const iv = fromBase64Url(m[2] as string);
  const ct = fromBase64Url(m[3] as string);
  if (iv === undefined || ct === undefined || iv.length !== 12) return undefined;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aad(purpose) },
      await stateKey(keyring, Number(m[1])),
      ct,
    );
    const v = JSON.parse(dec.decode(plain)) as { exp?: unknown; p?: unknown };
    if (typeof v.exp !== 'number' || now >= v.exp) return undefined;
    if (typeof v.p !== 'object' || v.p === null || Array.isArray(v.p)) return undefined;
    return v.p as Record<string, unknown>;
  } catch {
    return undefined;
  }
}
