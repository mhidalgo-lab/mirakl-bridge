// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { newId } from '../src/index.ts';

describe('newId', () => {
  it('is prefix, underscore and 26 lower-case base32 characters', () => {
    expect(newId('usr')).toMatch(/^usr_[a-z2-7]{26}$/);
  });

  it('is unique in practice', () => {
    expect(new Set(Array.from({ length: 2000 }, () => newId('wsp'))).size).toBe(2000);
  });

  it('is deterministic for a given random source and uses all bits', () => {
    const zero = (n: number): Uint8Array => new Uint8Array(n);
    const ones = (n: number): Uint8Array => new Uint8Array(n).fill(255);
    expect(newId('tkn', zero)).toBe(`tkn_${'a'.repeat(26)}`);
    expect(newId('tkn', ones)).toBe(`tkn_${'7'.repeat(26)}`);
  });

  it('rejects a bad prefix or a short random source', () => {
    expect(() => newId('Bad')).toThrow(RangeError);
    expect(() => newId('usr', () => new Uint8Array(3))).toThrow(RangeError);
  });
});
