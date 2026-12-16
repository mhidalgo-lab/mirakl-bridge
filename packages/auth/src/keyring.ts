// SPDX-License-Identifier: Apache-2.0
// Master keys (P2-03, ADR-0018): `v<N>:<base64url of 32 bytes>` in MB_MASTER_KEY (current) and
// MB_MASTER_KEY_PREVIOUS (comma-separated, still needed while data keys are re-wrapped). Keys are imported as
// non-extractable CryptoKeys and kept in a module-private map: nothing outside this package's sealing code can read them.
import { type Random, webCryptoRandom } from '@mirakl-bridge/core';
import { fromBase64Url, toBase64Url } from './base64url.ts';

export type KeyErrorCode = 'missing' | 'malformed' | 'duplicate-version' | 'unknown-version' | 'wrong-key';

/** A key problem. Messages and hints name the environment variable, never any key material. */
export class KeyError extends Error {
  readonly code: KeyErrorCode;
  readonly hint: string;
  constructor(code: KeyErrorCode, message: string, hint: string) {
    super(message);
    this.name = 'KeyError';
    this.code = code;
    this.hint = hint;
  }
}

const CURRENT_HINT =
  'Set MB_MASTER_KEY to v<N>:<base64url of 32 random bytes>; `mirakl-bridge admin key generate` prints a fresh one.';
const PREVIOUS_HINT =
  'MB_MASTER_KEY_PREVIOUS holds older keys in the same v<N>:<base64url> format, comma-separated, until rotation is done.';

export const MAX_KEY_VERSION = 1_000_000;
const KEY_PATTERN = /^v(\d{1,7}):([A-Za-z0-9_-]{43})$/;

export function parseMasterKey(text: string): { version: number; raw: Uint8Array } {
  const m = KEY_PATTERN.exec(text.trim());
  const version = m ? Number(m[1]) : 0;
  const raw = m ? fromBase64Url(m[2] as string) : undefined;
  if (
    !m ||
    !raw ||
    raw.length !== 32 ||
    !Number.isInteger(version) ||
    version < 1 ||
    version > MAX_KEY_VERSION
  ) {
    throw new KeyError(
      'malformed',
      'A master key is malformed (expected v<N>:<43 base64url characters>).',
      CURRENT_HINT,
    );
  }
  return { version, raw };
}

/** The env-format text of a fresh master key, for `admin init`. */
export function generateMasterKey(version: number, random: Random = webCryptoRandom): string {
  if (!Number.isInteger(version) || version < 1 || version > MAX_KEY_VERSION) {
    throw new KeyError(
      'malformed',
      'A master key version must be an integer from 1 to 1000000.',
      CURRENT_HINT,
    );
  }
  return `v${version}:${toBase64Url(random.bytes(32))}`;
}

const KEYS = new WeakMap<Keyring, ReadonlyMap<number, CryptoKey>>();
/** The same key material as HKDF input (non-extractable too), for keys derived for other purposes (sign-in state). */
const DERIVE = new WeakMap<Keyring, ReadonlyMap<number, CryptoKey>>();

export class Keyring {
  readonly current: { readonly version: number };

  constructor(
    keys: ReadonlyMap<number, CryptoKey>,
    currentVersion: number,
    derive: ReadonlyMap<number, CryptoKey> = new Map(),
  ) {
    this.current = Object.freeze({ version: currentVersion });
    KEYS.set(this, keys);
    DERIVE.set(this, derive);
    Object.freeze(this);
  }

  has(version: number): boolean {
    return KEYS.get(this)?.has(version) ?? false;
  }

  versions(): number[] {
    return [...(KEYS.get(this)?.keys() ?? [])].sort((a, b) => a - b);
  }
}

/** Package-internal: the CryptoKey of a version. Not exported from the package index. */
export function masterKeyFor(keyring: Keyring, version: number): CryptoKey {
  const key = KEYS.get(keyring)?.get(version);
  if (!key) {
    throw new KeyError(
      'unknown-version',
      `No master key of version ${version} is configured.`,
      `Put the v${version} key in MB_MASTER_KEY_PREVIOUS (or MB_MASTER_KEY) so the data can be opened. ${PREVIOUS_HINT}`,
    );
  }
  return key;
}

/** Package-internal: the HKDF input key of a version, for `derive`-style uses. Not exported from the package index. */
export function deriveKeyFor(keyring: Keyring, version: number): CryptoKey {
  const key = DERIVE.get(keyring)?.get(version);
  if (!key) masterKeyFor(keyring, version); // throws the unknown-version KeyError
  if (!key) throw new KeyError('unknown-version', 'No such master key.', PREVIOUS_HINT);
  return key;
}

async function importKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw as Uint8Array<ArrayBuffer>, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function loadKeyring(input: { current?: string; previous?: string }): Promise<Keyring> {
  if (input.current === undefined || input.current.trim() === '') {
    throw new KeyError('missing', 'MB_MASTER_KEY is not set.', CURRENT_HINT);
  }
  let current: { version: number; raw: Uint8Array };
  try {
    current = parseMasterKey(input.current);
  } catch {
    throw new KeyError('malformed', 'MB_MASTER_KEY is malformed.', CURRENT_HINT);
  }
  const parsed = [current];
  const previous = (input.previous ?? '').trim();
  if (previous !== '') {
    for (const part of previous.split(',')) {
      try {
        parsed.push(parseMasterKey(part));
      } catch {
        throw new KeyError('malformed', 'MB_MASTER_KEY_PREVIOUS has a malformed entry.', PREVIOUS_HINT);
      }
    }
  }
  const keys = new Map<number, CryptoKey>();
  const derive = new Map<number, CryptoKey>();
  for (const k of parsed) {
    if (keys.has(k.version)) {
      throw new KeyError(
        'duplicate-version',
        `Master key version ${k.version} appears more than once.`,
        'Each version may be given once, across MB_MASTER_KEY and MB_MASTER_KEY_PREVIOUS.',
      );
    }
    keys.set(k.version, await importKey(k.raw));
    derive.set(
      k.version,
      await crypto.subtle.importKey('raw', k.raw as Uint8Array<ArrayBuffer>, 'HKDF', false, ['deriveKey']),
    );
  }
  return new Keyring(keys, current.version, derive);
}
