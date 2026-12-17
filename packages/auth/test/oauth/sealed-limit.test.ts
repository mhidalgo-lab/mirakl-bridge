// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  generateMasterKey,
  limitKeyFor,
  loadKeyring,
  OAUTH_REFRESH_GRACE_MS,
  OAUTH_REQUEST_TTL_MS,
  openAuthorizationRequest,
  openGrace,
  openState,
  sealAuthorizationRequest,
  sealGrace,
  sealState,
} from '../../src/index.ts';

const K1 = generateMasterKey(1);
const K2 = generateMasterKey(2);
const NOW = 1_800_000_000_000;
const payload = { clientId: 'dcr_x', redirectUri: 'https://a.example/cb', state: 's' };
const pair = {
  accessToken: `mbo_${'A'.repeat(43)}`,
  refreshToken: `mbr_${'B'.repeat(43)}`,
  accessExpiresAt: NOW + 3_600_000,
  refreshExpiresAt: NOW + 86_400_000,
};
const HASH = 'a'.repeat(64);

const tamper = (text: string): string => {
  const i = text.lastIndexOf('.') + 3;
  return `${text.slice(0, i)}${text[i] === 'A' ? 'B' : 'A'}${text.slice(i + 1)}`;
};

describe('sealed authorization request', () => {
  it('round-trips for its session', async () => {
    const ring = await loadKeyring({ current: K1 });
    const text = await sealAuthorizationRequest(ring, payload, 'ses_1', NOW);
    expect(text).toMatch(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
    expect(await openAuthorizationRequest(ring, text, 'ses_1', NOW + 1000)).toEqual(payload);
    expect(await openAuthorizationRequest(await loadKeyring({ current: K1 }), text, 'ses_1', NOW)).toEqual(
      payload,
    );
  });
  it('is bound to the session', async () => {
    const ring = await loadKeyring({ current: K1 });
    const text = await sealAuthorizationRequest(ring, payload, 'ses_1', NOW);
    expect(await openAuthorizationRequest(ring, text, 'ses_2', NOW)).toBeUndefined();
    expect(await openAuthorizationRequest(ring, text, '', NOW)).toBeUndefined();
  });
  it('expires after ten minutes', async () => {
    const ring = await loadKeyring({ current: K1 });
    const text = await sealAuthorizationRequest(ring, payload, 's', NOW);
    expect(await openAuthorizationRequest(ring, text, 's', NOW + OAUTH_REQUEST_TTL_MS - 1)).toBeDefined();
    expect(await openAuthorizationRequest(ring, text, 's', NOW + OAUTH_REQUEST_TTL_MS)).toBeUndefined();
  });
  it('refuses tampered, malformed and foreign text', async () => {
    const ring = await loadKeyring({ current: K1 });
    const text = await sealAuthorizationRequest(ring, payload, 's', NOW);
    for (const bad of [
      tamper(text),
      text.slice(0, -2),
      `${text}A`,
      text.replace(/^v1/, 'v2'),
      '',
      'x',
      'v1..',
      undefined,
    ]) {
      expect(await openAuthorizationRequest(ring, bad, 's', NOW), String(bad)).toBeUndefined();
    }
    expect(
      await openAuthorizationRequest(ring, 'v1.AAAAAAAAAAAAAAAA.'.padEnd(9000, 'A'), 's', NOW),
    ).toBeUndefined();
    // another master key
    expect(
      await openAuthorizationRequest(await loadKeyring({ current: K2 }), text, 's', NOW),
    ).toBeUndefined();
  });
  it('is not interchangeable with the sign-in state or the grace blob', async () => {
    const ring = await loadKeyring({ current: K1 });
    const signin = await sealState(ring, 'signin', payload, NOW);
    expect(await openAuthorizationRequest(ring, signin, 'signin', NOW)).toBeUndefined();
    const req = await sealAuthorizationRequest(ring, payload, HASH, NOW);
    expect(await openState(ring, 'signin', req, NOW)).toBeUndefined();
    expect(await openGrace(ring, req, HASH, NOW)).toBeUndefined();
  });
  it('opens with an older key version after rotation, and seals with the current one', async () => {
    const old = await loadKeyring({ current: K1 });
    const text = await sealAuthorizationRequest(old, payload, 's', NOW);
    const rotated = await loadKeyring({ current: K2, previous: K1 });
    expect(await openAuthorizationRequest(rotated, text, 's', NOW)).toEqual(payload);
    const fresh = await sealAuthorizationRequest(rotated, payload, 's', NOW);
    expect(fresh.startsWith('v2.')).toBe(true);
    expect(await openAuthorizationRequest(await loadKeyring({ current: K2 }), fresh, 's', NOW)).toEqual(
      payload,
    );
    // without the old key the old blob is refused, not thrown
    expect(
      await openAuthorizationRequest(await loadKeyring({ current: K2 }), text, 's', NOW),
    ).toBeUndefined();
  });
  it('uses a fresh iv every time', async () => {
    const ring = await loadKeyring({ current: K1 });
    expect(await sealAuthorizationRequest(ring, payload, 's', NOW)).not.toBe(
      await sealAuthorizationRequest(ring, payload, 's', NOW),
    );
  });
});

describe('sealed grace pair', () => {
  it('round-trips for the old hash within 30 seconds', async () => {
    const ring = await loadKeyring({ current: K1 });
    const text = await sealGrace(ring, pair, HASH, NOW);
    expect(await openGrace(ring, text, HASH, NOW + 1)).toEqual(pair);
    expect(await openGrace(ring, text, HASH, NOW + OAUTH_REFRESH_GRACE_MS - 1)).toEqual(pair);
    expect(await openGrace(ring, text, HASH, NOW + OAUTH_REFRESH_GRACE_MS)).toBeUndefined();
  });
  it('is bound to the old hash and refuses tampering', async () => {
    const ring = await loadKeyring({ current: K1 });
    const text = await sealGrace(ring, pair, HASH, NOW);
    expect(await openGrace(ring, text, 'b'.repeat(64), NOW)).toBeUndefined();
    expect(await openGrace(ring, tamper(text), HASH, NOW)).toBeUndefined();
    expect(await openGrace(ring, undefined, HASH, NOW)).toBeUndefined();
    expect(await openGrace(await loadKeyring({ current: K2 }), text, HASH, NOW)).toBeUndefined();
  });
  it('refuses a payload of the wrong shape', async () => {
    const ring = await loadKeyring({ current: K1 });
    const wrong = await sealAuthorizationRequest(ring, { accessToken: 1 }, HASH, NOW);
    expect(await openGrace(ring, wrong, HASH, NOW)).toBeUndefined();
  });
  it('opens with an older key version', async () => {
    const text = await sealGrace(await loadKeyring({ current: K1 }), pair, HASH, NOW);
    expect(await openGrace(await loadKeyring({ current: K2, previous: K1 }), text, HASH, NOW)).toEqual(pair);
  });
});

describe('limitKeyFor', () => {
  it('is a namespace and 32 hex characters, stable per key', async () => {
    const ring = await loadKeyring({ current: K1 });
    const k = await limitKeyFor(ring, 'oauth-token-ip', '203.0.113.7');
    expect(k).toMatch(/^oauth-token-ip:[0-9a-f]{32}$/);
    expect(await limitKeyFor(ring, 'oauth-token-ip', '203.0.113.7')).toBe(k);
    expect(await limitKeyFor(await loadKeyring({ current: K1 }), 'oauth-token-ip', '203.0.113.7')).toBe(k);
    expect(k).not.toContain('203.0.113.7');
  });
  it('differs by namespace, value and master key', async () => {
    const ring = await loadKeyring({ current: K1 });
    const k = await limitKeyFor(ring, 'a', 'x');
    expect((await limitKeyFor(ring, 'b', 'x')).split(':')[1]).not.toBe(k.split(':')[1]);
    expect(await limitKeyFor(ring, 'a', 'y')).not.toBe(k);
    expect(await limitKeyFor(await loadKeyring({ current: K2 }), 'a', 'x')).not.toBe(k);
    // uses the current key only: with K2 current and K1 previous it equals K2-only
    expect(await limitKeyFor(await loadKeyring({ current: K2, previous: K1 }), 'a', 'x')).toBe(
      await limitKeyFor(await loadKeyring({ current: K2 }), 'a', 'x'),
    );
  });
});
