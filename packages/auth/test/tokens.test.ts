// SPDX-License-Identifier: Apache-2.0
import type { TokenRecord } from '@mirakl-bridge/storage';
import { describe, expect, it } from 'vitest';
import {
  bearerToken,
  DEFAULT_DEVICE_TOKEN_TTL_MS,
  hashToken,
  isLive,
  MAX_LIVE_DEVICE_TOKENS_PER_USER,
  newToken,
  timingSafeEqualHex,
  tokenKind,
} from '../src/index.ts';

describe('tokens', () => {
  it('has the agreed format and is unique', () => {
    const d = newToken('device');
    const a = newToken('admin');
    expect(d).toMatch(/^mbd_[A-Za-z0-9_-]{43}$/);
    expect(a).toMatch(/^mba_[A-Za-z0-9_-]{43}$/);
    expect(new Set(Array.from({ length: 200 }, () => newToken('device'))).size).toBe(200);
  });

  it('uses the injected random source', () => {
    const t = newToken('device', { bytes: (n) => new Uint8Array(n) });
    expect(t).toBe(`mbd_${'A'.repeat(43)}`);
  });

  it('detects the kind strictly', () => {
    expect(tokenKind(newToken('device'))).toBe('device');
    expect(tokenKind(newToken('admin'))).toBe('admin');
    for (const bad of [
      '',
      'mbd_',
      `mbd_${'A'.repeat(42)}`,
      `mbd_${'A'.repeat(44)}`,
      `mbx_${'A'.repeat(43)}`,
      `MBD_${'A'.repeat(43)}`,
      `mbd_${'A'.repeat(42)}=`,
      `mbd_${'A'.repeat(42)}\n`,
      ` mbd_${'A'.repeat(43)}`,
    ]) {
      expect(tokenKind(bad), bad).toBeUndefined();
    }
  });

  it('hashes to lower-case hex SHA-256 (known vector)', async () => {
    expect(await hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(await hashToken(newToken('device'))).toMatch(/^[0-9a-f]{64}$/);
  });

  it('parses bearer headers strictly', () => {
    const t = newToken('device');
    expect(bearerToken(`Bearer ${t}`)).toBe(t);
    expect(bearerToken(`bearer ${t}`)).toBe(t);
    expect(bearerToken(`BEARER ${t}`)).toBe(t);
    for (const bad of [
      null,
      '',
      'Bearer',
      'Bearer ',
      `Bearer  ${t}`,
      `Bearer ${t} `,
      ` Bearer ${t}`,
      `Basic ${t}`,
      `Bearer ${t} x`,
      `Bearer ${t}\n`,
      'Bearer a b',
      'Bearer ä',
      `Bearer ${'a'.repeat(300)}`,
      `Bearer\t${t}`,
      `Bearer${t}`,
    ]) {
      expect(bearerToken(bad), String(bad)).toBeUndefined();
    }
  });

  const base: TokenRecord = {
    id: 't',
    kind: 'device',
    userId: 'u',
    name: 'n',
    hash: 'h',
    createdAt: 0,
    writes: false,
  };
  it('isLive checks revocation and expiry', () => {
    expect(isLive(base, 10)).toBe(true);
    expect(isLive({ ...base, expiresAt: 11 }, 10)).toBe(true);
    expect(isLive({ ...base, expiresAt: 10 }, 10)).toBe(false);
    expect(isLive({ ...base, expiresAt: 5 }, 10)).toBe(false);
    expect(isLive({ ...base, revokedAt: 1 }, 10)).toBe(false);
  });

  it('compares hex in constant-time style', () => {
    expect(timingSafeEqualHex('ab12', 'ab12')).toBe(true);
    expect(timingSafeEqualHex('ab12', 'ab13')).toBe(false);
    expect(timingSafeEqualHex('ab12', 'ab1')).toBe(false);
    expect(timingSafeEqualHex('', '')).toBe(true);
  });

  it('exposes the limits', () => {
    expect(DEFAULT_DEVICE_TOKEN_TTL_MS).toBe(7_776_000_000);
    expect(MAX_LIVE_DEVICE_TOKENS_PER_USER).toBe(10);
  });
});
