// SPDX-License-Identifier: Apache-2.0
// Keys of the rate-limit counters of the unauthenticated OAuth endpoints (ADR-0023): `<namespace>:<32 hex characters of
// an HMAC-SHA256 of the value>`, the HMAC key derived with HKDF (info `mirakl-bridge limit-keys v1`) from the current
// master key. A stored counter then holds no client address, and nobody can compute a counter key without the key.
import { hex } from '../base64url.ts';
import type { Keyring } from '../keyring.ts';
import { derivedKey } from './derive.ts';

export const LIMIT_KEYS_INFO = 'mirakl-bridge limit-keys v1';

export async function limitKeyFor(keyring: Keyring, namespace: string, value: string): Promise<string> {
  const key = await derivedKey(keyring, keyring.current.version, LIMIT_KEYS_INFO, 'hmac');
  const mac = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${namespace}\n${value}`)),
  );
  return `${namespace}:${hex(mac).slice(0, 32)}`;
}
