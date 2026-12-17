// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  bearerToken,
  grantedScope,
  isDcrClientId,
  isValidCodeChallenge,
  isValidCodeVerifier,
  newDcrClientId,
  newDeviceHash,
  newOAuthSecret,
  OAUTH_ACCESS_TTL_MS,
  OAUTH_CODE_TTL_MS,
  OAUTH_DEVICE_TTL_MS,
  OAUTH_REFRESH_GRACE_MS,
  OAUTH_REFRESH_TTL_MS,
  OAUTH_REQUEST_TTL_MS,
  OAUTH_SCOPE,
  oauthSecretKind,
  tokenKind,
  verifyPkceS256,
} from '../../src/index.ts';

const fixed = (byte: number) => ({ bytes: (n: number) => new Uint8Array(n).fill(byte) });

describe('OAuth secrets', () => {
  it('has the documented prefixes and length', () => {
    for (const [kind, prefix] of [
      ['code', 'mbc_'],
      ['access', 'mbo_'],
      ['refresh', 'mbr_'],
      ['client_secret', 'mbs_'],
    ] as const) {
      const t = newOAuthSecret(kind);
      expect(t).toMatch(new RegExp(`^${prefix}[A-Za-z0-9_-]{43}$`));
      expect(oauthSecretKind(t)).toBe(kind);
      expect(newOAuthSecret(kind)).not.toBe(t);
    }
  });
  it('uses the injected random source', () => {
    expect(newOAuthSecret('access', fixed(0))).toBe(`mbo_${'A'.repeat(43)}`);
  });
  it('recognises only the strict pattern', () => {
    const ok = newOAuthSecret('refresh');
    expect(oauthSecretKind(ok)).toBe('refresh');
    for (const bad of [
      '',
      ok.slice(0, -1),
      `${ok}A`,
      `${ok} `,
      ok.replace('mbr_', 'mbx_'),
      ok.replace('mbr_', 'MBR_'),
      `${ok.slice(0, -1)}=`,
      `${ok.slice(0, -1)}+`,
      `mbd_${'A'.repeat(43)}`,
      `\n${ok}`,
    ]) {
      expect(oauthSecretKind(bad)).toBeUndefined();
    }
  });
  it('is accepted as a bearer token but is not an access token of ADR-0018', () => {
    for (const kind of ['code', 'access', 'refresh', 'client_secret'] as const) {
      const t = newOAuthSecret(kind);
      expect(bearerToken(`Bearer ${t}`)).toBe(t);
      expect(tokenKind(t)).toBeUndefined();
    }
  });
  it('makes DCR client ids and device hashes', async () => {
    const id = newDcrClientId();
    expect(id).toMatch(/^dcr_[A-Za-z0-9_-]{22}$/);
    expect(isDcrClientId(id)).toBe(true);
    expect(isDcrClientId(`${id}x`)).toBe(false);
    expect(isDcrClientId('dcr_short')).toBe(false);
    const h = await newDeviceHash();
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(await newDeviceHash()).not.toBe(h);
    expect(await newDeviceHash(fixed(0))).toBe(
      '66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925',
    );
  });
  it('fixes the lifetimes and the scope', () => {
    expect(OAUTH_CODE_TTL_MS).toBe(300_000);
    expect(OAUTH_ACCESS_TTL_MS).toBe(3_600_000);
    expect(OAUTH_REFRESH_TTL_MS).toBe(30 * 86_400_000);
    expect(OAUTH_DEVICE_TTL_MS).toBe(90 * 86_400_000);
    expect(OAUTH_REFRESH_GRACE_MS).toBe(30_000);
    expect(OAUTH_REQUEST_TTL_MS).toBe(600_000);
    expect(OAUTH_SCOPE).toBe('mirakl:read');
    for (const r of [undefined, '', 'mirakl:read', 'mirakl:write admin', 'openid']) {
      expect(grantedScope(r)).toBe('mirakl:read');
    }
  });
});

describe('PKCE S256', () => {
  // RFC 7636 appendix B
  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
  it('matches the RFC vector', async () => {
    expect(await verifyPkceS256(verifier, challenge)).toBe(true);
  });
  it('refuses a wrong verifier or challenge', async () => {
    expect(await verifyPkceS256(`${verifier.slice(0, -1)}A`, challenge)).toBe(false);
    expect(await verifyPkceS256(verifier, `${challenge.slice(0, -1)}A`)).toBe(false);
    expect(await verifyPkceS256(verifier, challenge.slice(0, -1))).toBe(false);
    expect(await verifyPkceS256('short', challenge)).toBe(false);
    expect(await verifyPkceS256(challenge, verifier)).toBe(false);
  });
  it('validates verifiers', () => {
    expect(isValidCodeVerifier('a'.repeat(43))).toBe(true);
    expect(isValidCodeVerifier('a'.repeat(128))).toBe(true);
    expect(isValidCodeVerifier('a-._~Z9'.repeat(7))).toBe(true);
    expect(isValidCodeVerifier('a'.repeat(42))).toBe(false);
    expect(isValidCodeVerifier('a'.repeat(129))).toBe(false);
    expect(isValidCodeVerifier(`${'a'.repeat(42)}+`)).toBe(false);
    expect(isValidCodeVerifier(`${'a'.repeat(42)} `)).toBe(false);
    expect(isValidCodeVerifier(`${'a'.repeat(42)}\n`)).toBe(false);
    expect(isValidCodeVerifier(`${'a'.repeat(42)}é`)).toBe(false);
  });
  it('validates challenges', () => {
    expect(isValidCodeChallenge(challenge)).toBe(true);
    expect(isValidCodeChallenge(`${challenge}A`)).toBe(false);
    expect(isValidCodeChallenge(challenge.slice(1))).toBe(false);
    expect(isValidCodeChallenge(`${challenge.slice(0, -1)}=`)).toBe(false);
    expect(isValidCodeChallenge(`${challenge.slice(0, -1)}+`)).toBe(false);
  });
});
