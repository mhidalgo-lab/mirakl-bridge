// SPDX-License-Identifier: Apache-2.0
// Key derivation and file authentication of configuration files (ADR-0031).
import { describe, expect, it } from 'vitest';
import {
  CONFIG_KDF_ITERATIONS,
  CONFIG_KDF_MAX_ITERATIONS,
  fileMac,
  newFileKeys,
  openFileKeys,
  parseProtection,
  passphraseProblem,
  seal,
  unseal,
  verifyFileMac,
} from '../src/index.ts';

const PASS = 'harbor lane lighthouse 7';

describe('configuration file keys', () => {
  it('derives the same keys from the passphrase and parameters, and others from another salt', async () => {
    const a = await newFileKeys(PASS);
    expect(a.protection.iterations).toBe(CONFIG_KDF_ITERATIONS);
    const sealed = await seal(a.keyring, 'a-secret-value', 'record');
    const doc = { x: 1, y: [true, 'z'] };
    const mac = await fileMac(a, doc);
    const again = await openFileKeys(PASS, a.protection);
    expect((await unseal(again.keyring, sealed, 'record')).reveal()).toBe('a-secret-value');
    // Key order and the `mac` member do not count.
    expect(await verifyFileMac(again, { y: [true, 'z'], mac, x: 1 })).toBe(true);
    expect(await verifyFileMac(again, { x: 2, y: [true, 'z'], mac })).toBe(false);
    await expect(unseal(again.keyring, sealed, 'another record')).rejects.toThrow();
    const b = await newFileKeys(PASS);
    expect(b.protection.salt).not.toBe(a.protection.salt);
    await expect(unseal(b.keyring, sealed, 'record')).rejects.toThrow();
  });

  it('bounds the parameters and refuses weak passphrases', () => {
    const salt = 'A'.repeat(22);
    const p = { kdf: 'PBKDF2-SHA-256', iterations: CONFIG_KDF_ITERATIONS, salt };
    expect(parseProtection(p)).toEqual(p);
    for (const bad of [
      { ...p, iterations: CONFIG_KDF_ITERATIONS - 1 },
      { ...p, iterations: CONFIG_KDF_MAX_ITERATIONS + 1 },
      { ...p, salt: 'AAAA' },
      { ...p, kdf: 'x' },
      { ...p, more: 1 },
      null,
      [],
    ])
      expect(parseProtection(bad)).toBeUndefined();
    expect(passphraseProblem(PASS)).toBeUndefined();
    expect(passphraseProblem('fourteen chars')).toMatch(/short/);
    expect(passphraseProblem('abababababababababab')).toMatch(/repeats/);
    expect(passphraseProblem('x'.repeat(2000))).toMatch(/long/);
  });
});
