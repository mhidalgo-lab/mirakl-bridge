// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  csrfMatches,
  csrfTokenFor,
  generateMasterKey,
  isRecentAuth,
  loadKeyring,
  openState,
  parseSessionCookie,
  RECENT_AUTH_WINDOW_MS,
  SIGNIN_STATE_TTL_MS,
  sealState,
} from '../../src/index.ts';

const K1 = generateMasterKey(1);
const K2 = generateMasterKey(2);
const NOW = 1_800_000_000_000;

describe('sealed sign-in state', () => {
  it('round-trips under the current master key, for its purpose only', async () => {
    const ring = await loadKeyring({ current: K1 });
    const text = await sealState(ring, 'signin', { provider: 'oidc', verifier: 'v', n: 1 }, NOW);
    expect(text).toMatch(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
    expect(await openState(ring, 'signin', text, NOW)).toEqual({ provider: 'oidc', verifier: 'v', n: 1 });
    expect(await openState(ring, 'setup', text, NOW)).toBeUndefined(); // another purpose
    // a second keyring from the same key derives the same state key
    expect(await openState(await loadKeyring({ current: K1 }), 'signin', text, NOW)).toBeDefined();
  });

  it('does not show its content, and seals the same payload differently each time', async () => {
    const ring = await loadKeyring({ current: K1 });
    const a = await sealState(ring, 'signin', { verifier: 'plainverifiervalue' }, NOW);
    const b = await sealState(ring, 'signin', { verifier: 'plainverifiervalue' }, NOW);
    expect(a).not.toBe(b);
    expect(a).not.toContain('plainverifiervalue');
    expect(atob(a.split('.')[2]?.replace(/-/g, '+').replace(/_/g, '/') ?? '')).not.toContain(
      'plainverifiervalue',
    );
  });

  it('expires after ten minutes', async () => {
    const ring = await loadKeyring({ current: K1 });
    const text = await sealState(ring, 'signin', { a: 1 }, NOW);
    expect(SIGNIN_STATE_TTL_MS).toBe(600_000);
    expect(await openState(ring, 'signin', text, NOW + 599_999)).toBeDefined();
    expect(await openState(ring, 'signin', text, NOW + 600_000)).toBeUndefined();
  });

  it('refuses tampering, another key, truncation and garbage without throwing', async () => {
    const ring = await loadKeyring({ current: K1 });
    const other = await loadKeyring({ current: K2 });
    const text = await sealState(ring, 'signin', { a: 1 }, NOW);
    const [v, iv, ct] = text.split('.') as [string, string, string];
    const flip = (s: string): string => `${s.slice(0, -2)}${s.endsWith('AA') ? 'BB' : 'AA'}`;
    for (const bad of [
      `${v}.${iv}.${flip(ct)}`,
      `${v}.${flip(iv)}.${ct}`,
      `v1.${iv}.${ct.slice(0, 10)}`,
      `v9.${iv}.${ct}`,
      '',
      'v1..',
      'x'.repeat(100),
      `${v}.${iv}.${ct}.extra`,
      'v1.AAAAAAAAAAAAAAAA.' + 'A'.repeat(5000),
    ])
      expect(await openState(ring, 'signin', bad, NOW), bad.slice(0, 30)).toBeUndefined();
    expect(await openState(other, 'signin', text, NOW)).toBeUndefined();
    expect(await openState(ring, 'signin', undefined, NOW)).toBeUndefined();
  });

  it('opens state sealed under a previous key while it is still configured', async () => {
    const old = await loadKeyring({ current: K1 });
    const text = await sealState(old, 'setup', { a: 1 }, NOW);
    const rotated = await loadKeyring({ current: K2, previous: K1 });
    expect(await openState(rotated, 'setup', text, NOW)).toEqual({ a: 1 });
    expect((await sealState(rotated, 'setup', {}, NOW)).startsWith('v2.')).toBe(true);
    expect(await openState(await loadKeyring({ current: K2 }), 'setup', text, NOW)).toBeUndefined();
  });
});

describe('session cookie and CSRF helpers', () => {
  const secret = 'S'.repeat(43);
  it('parses only <ses_id>.<43 base64url>', () => {
    const id = `ses_${'a'.repeat(26)}`;
    expect(parseSessionCookie(`${id}.${secret}`)).toEqual({ id, secret });
    for (const bad of [
      undefined,
      '',
      id,
      `${id}.`,
      `${id}.short`,
      `usr_${'a'.repeat(26)}.${secret}`,
      `ses_${'A'.repeat(26)}.${secret}`,
      `${id}.${secret}x`,
      `${id}.${secret}.${secret}`,
      `${'x'.repeat(200)}`,
    ])
      expect(parseSessionCookie(bad), String(bad)).toBeNull();
  });

  it('derives the CSRF token from the secret and compares it', async () => {
    const t = await csrfTokenFor(secret);
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(t).not.toContain(secret);
    expect(await csrfTokenFor(secret)).toBe(t);
    expect(await csrfTokenFor('T'.repeat(43))).not.toBe(t);
    expect(await csrfMatches(secret, t)).toBe(true);
    for (const bad of [undefined, null, '', t.slice(1), `${t}x`, await csrfTokenFor('T'.repeat(43))])
      expect(await csrfMatches(secret, bad)).toBe(false);
  });

  it('calls a sign-in recent for under ten minutes', () => {
    expect(RECENT_AUTH_WINDOW_MS).toBe(600_000);
    expect(isRecentAuth(NOW, NOW)).toBe(true);
    expect(isRecentAuth(NOW, NOW + 599_999)).toBe(true);
    expect(isRecentAuth(NOW, NOW + 600_000)).toBe(false);
    expect(isRecentAuth(NOW + 1, NOW)).toBe(false); // from the future
  });
});
