// SPDX-License-Identifier: Apache-2.0
// Envelope encryption (P2-03, ADR-0018): a random data key per secret; the secret is AES-GCM encrypted with the credential
// id as additional data, the data key is AES-GCM wrapped by a master key (its own iv, additional data bound to the id).
import { type Random, Secret, webCryptoRandom } from '@mirakl-bridge/core';
import type { SealedSecret } from '@mirakl-bridge/storage';
import { fromBase64Url, toBase64Url } from './base64url.ts';
import { KeyError, type Keyring, masterKeyFor } from './keyring.ts';

const IV_BYTES = 12;
const KEY_BYTES = 32;
const TAG_BYTES = 16;
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

const dkAad = (aad: string) => enc.encode(`mb-dk:v1:${aad}`);
const ctAad = (aad: string) => enc.encode(`mb-ct:v1:${aad}`);

function wrongKey(): KeyError {
  return new KeyError(
    'wrong-key',
    'A stored secret could not be opened: wrong master key, or the record was altered or belongs to another credential.',
    'Check MB_MASTER_KEY (and MB_MASTER_KEY_PREVIOUS during rotation) against the key that sealed the data.',
  );
}

function malformed(): KeyError {
  return new KeyError(
    'malformed',
    'A sealed secret record is malformed.',
    'The stored record was altered or truncated; restore it from a backup or re-enter the secret.',
  );
}

interface Parts {
  kv: number;
  dk: Uint8Array<ArrayBuffer>;
  iv: Uint8Array<ArrayBuffer>;
  ct: Uint8Array<ArrayBuffer>;
}

/** Strict shape check before anything is decrypted. */
function parse(s: SealedSecret): Parts {
  const o = s as unknown as Record<string, unknown>;
  if (!o || typeof o !== 'object' || o['v'] !== 1) throw malformed();
  const { kv, dk, iv, ct } = o;
  if (typeof kv !== 'number' || !Number.isInteger(kv) || kv < 1) throw malformed();
  if (typeof dk !== 'string' || typeof iv !== 'string' || typeof ct !== 'string') throw malformed();
  const dkB = fromBase64Url(dk);
  const ivB = fromBase64Url(iv);
  const ctB = fromBase64Url(ct);
  if (!dkB || dkB.length !== IV_BYTES + KEY_BYTES + TAG_BYTES) throw malformed();
  if (!ivB || ivB.length !== IV_BYTES) throw malformed();
  if (!ctB || ctB.length < TAG_BYTES) throw malformed();
  return { kv, dk: dkB, iv: ivB, ct: ctB };
}

async function wrap(master: CryptoKey, dataKey: Uint8Array, aad: string, random: Random): Promise<string> {
  const iv = random.bytes(IV_BYTES);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as Uint8Array<ArrayBuffer>, additionalData: dkAad(aad) },
      master,
      dataKey as Uint8Array<ArrayBuffer>,
    ),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv, 0);
  out.set(ct, iv.length);
  return toBase64Url(out);
}

async function unwrap(
  master: CryptoKey,
  dk: Uint8Array<ArrayBuffer>,
  aad: string,
): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const raw = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: dk.slice(0, IV_BYTES), additionalData: dkAad(aad) },
      master,
      dk.slice(IV_BYTES),
    );
    return new Uint8Array(raw);
  } catch {
    throw wrongKey();
  }
}

/** Seals `plaintext` under a fresh data key wrapped by the current master key. `aad` is the credential id. */
export async function seal(
  keyring: Keyring,
  plaintext: string,
  aad: string,
  random: Random = webCryptoRandom,
): Promise<SealedSecret> {
  const master = masterKeyFor(keyring, keyring.current.version);
  const dataKeyBytes = random.bytes(KEY_BYTES);
  const iv = random.bytes(IV_BYTES);
  const dataKey = await crypto.subtle.importKey(
    'raw',
    dataKeyBytes as Uint8Array<ArrayBuffer>,
    'AES-GCM',
    false,
    ['encrypt'],
  );
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as Uint8Array<ArrayBuffer>, additionalData: ctAad(aad) },
      dataKey,
      enc.encode(plaintext),
    ),
  );
  const dk = await wrap(master, dataKeyBytes, aad, random);
  dataKeyBytes.fill(0);
  return { v: 1, kv: keyring.current.version, dk, iv: toBase64Url(iv), ct: toBase64Url(ct) };
}

/** Opens a sealed secret into a core `Secret`. Fails closed with a KeyError; never returns partial data. */
export async function unseal(keyring: Keyring, sealed: SealedSecret, aad: string): Promise<Secret> {
  const p = parse(sealed);
  const master = masterKeyFor(keyring, p.kv);
  const dataKeyBytes = await unwrap(master, p.dk, aad);
  try {
    const dataKey = await crypto.subtle.importKey('raw', dataKeyBytes, 'AES-GCM', false, ['decrypt']);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: p.iv, additionalData: ctAad(aad) },
      dataKey,
      p.ct,
    );
    return new Secret(dec.decode(plain));
  } catch {
    throw wrongKey();
  } finally {
    dataKeyBytes.fill(0);
  }
}

/** Re-wraps only the data key under the current master key; the secret's ciphertext is unchanged. */
export async function rewrap(
  keyring: Keyring,
  sealed: SealedSecret,
  aad: string,
  random: Random = webCryptoRandom,
): Promise<SealedSecret> {
  const p = parse(sealed);
  if (p.kv === keyring.current.version) return { ...sealed };
  const oldMaster = masterKeyFor(keyring, p.kv);
  const dataKeyBytes = await unwrap(oldMaster, p.dk, aad);
  try {
    const dk = await wrap(masterKeyFor(keyring, keyring.current.version), dataKeyBytes, aad, random);
    return { v: 1, kv: keyring.current.version, dk, iv: sealed.iv, ct: sealed.ct };
  } finally {
    dataKeyBytes.fill(0);
  }
}

/**
 * Re-wraps the data key of `sealed` from one keyring to another: opens it with `from` (the key version it names) and
 * wraps it under `to`'s current key. For moving a database between deployments that hold different master keys. Only
 * `dk` and `kv` change; the secret's ciphertext is untouched and no plaintext secret is ever produced.
 */
export async function rewrapBetween(
  from: Keyring,
  to: Keyring,
  sealed: SealedSecret,
  aad: string,
  random: Random = webCryptoRandom,
): Promise<SealedSecret> {
  const p = parse(sealed);
  const dataKeyBytes = await unwrap(masterKeyFor(from, p.kv), p.dk, aad);
  try {
    const dk = await wrap(masterKeyFor(to, to.current.version), dataKeyBytes, aad, random);
    return { v: 1, kv: to.current.version, dk, iv: sealed.iv, ct: sealed.ct };
  } finally {
    dataKeyBytes.fill(0);
  }
}

export function sealedVersion(sealed: SealedSecret): number {
  return sealed.kv;
}
