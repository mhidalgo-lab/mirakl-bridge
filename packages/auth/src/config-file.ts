// SPDX-License-Identifier: Apache-2.0
// Cryptography of a configuration file (P8-05, ADR-0031). The passphrase becomes a 256-bit key with PBKDF2-SHA-256 and a
// random salt; HKDF splits it into a wrapping key and a MAC key. Secrets are sealed with the same envelope as stored
// secrets (`seal.ts`) under a keyring made of the wrapping key, with the record they belong to as associated data, and
// the whole file carries an HMAC. PBKDF2 because this package is web-only and Web Crypto has no memory-hard function.
import { type Random, webCryptoRandom } from '@mirakl-bridge/core';
import { fromBase64Url, toBase64Url } from './base64url.ts';
import { type Keyring, loadKeyring } from './keyring.ts';

/** OWASP Password Storage Cheat Sheet figure for PBKDF2-HMAC-SHA-256; what a new file uses. */
export const CONFIG_KDF_ITERATIONS = 600_000;
/** The most a file may ask for: bounds the work a hostile file can cause. */
export const CONFIG_KDF_MAX_ITERATIONS = 5_000_000;
export const CONFIG_KDF_NAME = 'PBKDF2-SHA-256';
export const MIN_PASSPHRASE_LENGTH = 15;
export const MAX_PASSPHRASE_LENGTH = 1024;
const MIN_DISTINCT = 5;
const SALT_BYTES = 16;
const MAX_DEPTH = 8;
const enc = new TextEncoder();

export interface FileProtection {
  readonly kdf: typeof CONFIG_KDF_NAME;
  readonly iterations: number;
  /** base64url of 16 random bytes. */
  readonly salt: string;
}

export interface FileKeys {
  readonly protection: FileProtection;
  /** Seals and opens the secrets of this file (`seal` / `unseal`). */
  readonly keyring: Keyring;
  readonly macKey: CryptoKey;
}

/** Why a passphrase is refused for a new file, or undefined. Never contains the passphrase. */
export function passphraseProblem(passphrase: string): string | undefined {
  const chars = [...passphrase.normalize('NFC')];
  if (chars.length < MIN_PASSPHRASE_LENGTH)
    return `The passphrase is too short: use at least ${MIN_PASSPHRASE_LENGTH} characters.`;
  if (chars.length > MAX_PASSPHRASE_LENGTH) return 'The passphrase is too long.';
  if (new Set(chars).size < MIN_DISTINCT)
    return 'The passphrase repeats too few characters: use several words or a generated one.';
  return undefined;
}

/** Strict check of the parameters read from a file, before any work is done with them. */
export function parseProtection(value: unknown): FileProtection | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const o = value as Record<string, unknown>;
  if (Object.keys(o).sort().join() !== 'iterations,kdf,salt') return undefined;
  const { kdf, iterations, salt } = o;
  if (kdf !== CONFIG_KDF_NAME || typeof salt !== 'string' || typeof iterations !== 'number') return undefined;
  if (!Number.isSafeInteger(iterations)) return undefined;
  if (iterations < CONFIG_KDF_ITERATIONS || iterations > CONFIG_KDF_MAX_ITERATIONS) return undefined;
  if (salt.length > 64 || fromBase64Url(salt)?.length !== SALT_BYTES) return undefined;
  return { kdf, iterations, salt };
}

/** Derives the keys of a file from its passphrase and parameters (checked by `parseProtection`). */
export async function openFileKeys(passphrase: string, protection: FileProtection): Promise<FileKeys> {
  const checked = parseProtection(protection);
  if (checked === undefined) throw new Error('configuration file: parameters out of bounds');
  if (passphrase.length > MAX_PASSPHRASE_LENGTH * 2)
    throw new Error('configuration file: passphrase too long');
  const base = await crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase.normalize('NFC')),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const master = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        hash: 'SHA-256',
        salt: fromBase64Url(checked.salt) as Uint8Array<ArrayBuffer>,
        iterations: checked.iterations,
      },
      base,
      256,
    ),
  );
  const hkdf = await crypto.subtle.importKey('raw', master, 'HKDF', false, ['deriveBits']);
  master.fill(0);
  const expand = async (info: string): Promise<Uint8Array<ArrayBuffer>> =>
    new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(info) },
        hkdf,
        256,
      ),
    );
  const wrap = await expand('mb-config-wrap:v1');
  const mac = await expand('mb-config-mac:v1');
  const keyring = await loadKeyring({ current: `v1:${toBase64Url(wrap)}` });
  const macKey = await crypto.subtle.importKey('raw', mac, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
  wrap.fill(0);
  mac.fill(0);
  return { protection: checked, keyring, macKey };
}

/** Keys of a new file: fresh salt, current iteration count. */
export function newFileKeys(passphrase: string, random: Random = webCryptoRandom): Promise<FileKeys> {
  return openFileKeys(passphrase, {
    kdf: CONFIG_KDF_NAME,
    iterations: CONFIG_KDF_ITERATIONS,
    salt: toBase64Url(random.bytes(SALT_BYTES)),
  });
}

/** JSON with sorted object keys, so the MAC covers the content and not the layout. Depth is bounded. */
function canonical(value: unknown, depth: number): string {
  if (depth > MAX_DEPTH) throw new Error('configuration file: nested too deeply');
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v, depth + 1)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k], depth + 1)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const macInput = (document: Readonly<Record<string, unknown>>): Uint8Array<ArrayBuffer> => {
  const rest = Object.fromEntries(Object.entries(document).filter(([k]) => k !== 'mac'));
  return enc.encode(`mb-config-file:v1:${canonical(rest, 0)}`);
};

/** The MAC of a document (its own `mac` member excluded), base64url. */
export async function fileMac(keys: FileKeys, document: Readonly<Record<string, unknown>>): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.sign('HMAC', keys.macKey, macInput(document))));
}

/** Whether `document.mac` is the MAC of the rest (constant-time comparison by Web Crypto). */
export async function verifyFileMac(
  keys: FileKeys,
  document: Readonly<Record<string, unknown>>,
): Promise<boolean> {
  const mac = typeof document['mac'] === 'string' ? fromBase64Url(document['mac']) : undefined;
  if (mac === undefined || mac.length !== 32) return false;
  try {
    return await crypto.subtle.verify('HMAC', keys.macKey, mac, macInput(document));
  } catch {
    return false;
  }
}
