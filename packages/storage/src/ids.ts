// SPDX-License-Identifier: Apache-2.0
// Record ids: `<prefix>_<26 lower-case base32 chars>` from the platform's secure random source.

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const CHARS = 26;

/** Fills `n` bytes from the platform CSPRNG (Web Crypto, available on Node and Workers). */
export function secureRandom(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** A new random id such as `usr_k3j2...` (130 bits). `random` is injectable for tests. */
export function newId(prefix: string, random: (n: number) => Uint8Array = secureRandom): string {
  if (!/^[a-z]{2,8}$/.test(prefix)) throw new RangeError('id prefix must be 2-8 lower-case letters');
  const bytes = random(17); // 136 bits; 26 chars use 130 of them
  if (bytes.length < 17) throw new RangeError('random source returned too few bytes');
  let out = '';
  let acc = 0;
  let bits = 0;
  let i = 0;
  while (out.length < CHARS) {
    if (bits < 5) {
      acc = (acc << 8) | (bytes[i++] ?? 0);
      bits += 8;
    }
    bits -= 5;
    out += ALPHABET[(acc >> bits) & 31];
    acc &= (1 << bits) - 1;
  }
  return `${prefix}_${out}`;
}
