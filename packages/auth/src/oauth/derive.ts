// SPDX-License-Identifier: Apache-2.0
// Keys derived with HKDF-SHA256 from the master keys of the keyring, one purpose (`info`) each, cached per keyring.
// The same construction as the sign-in state (identity/signin-state.ts); the OAuth sealed blobs and the limit-key
// HMAC use it with their own `info` strings.
import { deriveKeyFor, type Keyring } from '../keyring.ts';

const enc = new TextEncoder();
const CACHE = new WeakMap<Keyring, Map<string, CryptoKey>>();

export type DerivedKind = 'aes' | 'hmac';

export async function derivedKey(
  keyring: Keyring,
  version: number,
  info: string,
  kind: DerivedKind,
): Promise<CryptoKey> {
  let byInfo = CACHE.get(keyring);
  if (byInfo === undefined) {
    byInfo = new Map();
    CACHE.set(keyring, byInfo);
  }
  const id = `${kind}:${version}:${info}`;
  const have = byInfo.get(id);
  if (have !== undefined) return have;
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode(info) },
    deriveKeyFor(keyring, version),
    kind === 'aes' ? { name: 'AES-GCM', length: 256 } : { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    kind === 'aes' ? ['encrypt', 'decrypt'] : ['sign'],
  );
  byInfo.set(id, key);
  return key;
}
