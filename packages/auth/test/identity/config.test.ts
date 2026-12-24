// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { assuranceWarnings, IdentityConfigError, parseIdentityConfig } from '../../src/index.ts';

const parse = (env: Record<string, string>, testMode = false) => parseIdentityConfig(env, { testMode });
const message = (env: Record<string, string>, testMode = false): string => {
  try {
    parse(env, testMode);
  } catch (e) {
    expect(e).toBeInstanceOf(IdentityConfigError);
    return `${(e as IdentityConfigError).variable}: ${(e as Error).message}`;
  }
  throw new Error('expected a configuration error');
};

describe('identity configuration', () => {
  it('has no providers and default sessions when nothing is set', () => {
    const c = parse({});
    expect(c.providers).toEqual([]);
    expect(c.allowDomains).toEqual([]);
    expect(c.sessionIdleMs).toBe(30 * 60_000);
    expect(c.sessionMaxMs).toBe(12 * 3_600_000);
  });

  it('reads every provider, the allow-list and the session limits', () => {
    const c = parse({
      MB_GOOGLE_CLIENT_ID: 'g-id',
      MB_GOOGLE_CLIENT_SECRET: 'g-secret',
      MB_GOOGLE_HOSTED_DOMAIN: 'Example.COM',
      MB_GITHUB_CLIENT_ID: 'gh-id',
      MB_GITHUB_CLIENT_SECRET: 'gh-secret',
      MB_OIDC_ISSUER: 'https://sso.example.com/realm',
      MB_OIDC_CLIENT_ID: 'o-id',
      MB_OIDC_CLIENT_SECRET: 'o-secret',
      MB_OIDC_LABEL: 'Harbor Lane SSO',
      MB_OIDC_SCOPES: 'openid email',
      MB_CF_ACCESS_TEAM: 'harbor-lane.cloudflareaccess.com',
      MB_CF_ACCESS_AUD: 'a'.repeat(64),
      MB_LOGIN_ALLOW_DOMAINS: 'Example.com, @example.test',
      MB_SESSION_IDLE_MINUTES: '15',
      MB_SESSION_MAX_HOURS: '8',
    });
    expect(c.providers.map((p) => p.kind)).toEqual(['google', 'github', 'oidc', 'cf-access']);
    expect(c.providers[0]).toMatchObject({ hostedDomain: 'example.com' });
    expect(c.providers[2]).toMatchObject({ label: 'Harbor Lane SSO', scopes: ['openid', 'email'] });
    expect(c.providers[3]).toMatchObject({ team: 'harbor-lane' });
    expect(c.allowDomains).toEqual(['example.com', 'example.test']);
    expect(c.sessionIdleMs).toBe(15 * 60_000);
    expect(c.sessionMaxMs).toBe(8 * 3_600_000);
    expect(
      parse({ MB_OIDC_ISSUER: 'https://i.example.com', MB_OIDC_CLIENT_ID: 'x', MB_OIDC_CLIENT_SECRET: 'y' })
        .providers[0],
    ).toMatchObject({
      label: 'Single sign-on',
      scopes: ['openid', 'email', 'profile'],
    });
  });

  it('keeps client secrets in Secret, out of JSON and strings', () => {
    const c = parse({ MB_GITHUB_CLIENT_ID: 'gh-id', MB_GITHUB_CLIENT_SECRET: 'very-secret-value' });
    expect(JSON.stringify(c)).not.toContain('very-secret-value');
    expect(String(c.providers[0]?.kind === 'github' ? c.providers[0].clientSecret : '')).not.toContain(
      'very-secret-value',
    );
  });

  it.each([
    [{ MB_GOOGLE_CLIENT_ID: 'x' }, 'MB_GOOGLE_CLIENT_SECRET'],
    [{ MB_GOOGLE_CLIENT_SECRET: 'x' }, 'MB_GOOGLE_CLIENT_ID'],
    [{ MB_GOOGLE_HOSTED_DOMAIN: 'example.com' }, 'MB_GOOGLE_CLIENT_ID'],
    [{ MB_GITHUB_CLIENT_ID: 'x' }, 'MB_GITHUB_CLIENT_SECRET'],
    [{ MB_GITHUB_CLIENT_SECRET: 'x' }, 'MB_GITHUB_CLIENT_ID'],
    [{ MB_OIDC_ISSUER: 'https://i.example.com' }, 'MB_OIDC_CLIENT_ID'],
    [{ MB_OIDC_CLIENT_ID: 'x', MB_OIDC_CLIENT_SECRET: 'y' }, 'MB_OIDC_ISSUER'],
    [{ MB_OIDC_ISSUER: 'https://i.example.com', MB_OIDC_CLIENT_ID: 'x' }, 'MB_OIDC_CLIENT_SECRET'],
    [{ MB_OIDC_LABEL: 'SSO' }, 'MB_OIDC_ISSUER'],
    [{ MB_CF_ACCESS_TEAM: 'harbor-lane' }, 'MB_CF_ACCESS_AUD'],
    [{ MB_CF_ACCESS_AUD: 'a'.repeat(64) }, 'MB_CF_ACCESS_TEAM'],
  ])('refuses a half-configured provider and names the variable %#', (env, variable) => {
    expect(message(env)).toMatch(new RegExp(`^${variable}:`));
  });

  it('refuses bad values with the variable named, never the value', () => {
    const cases: Array<[Record<string, string>, string]> = [
      [
        { MB_GOOGLE_CLIENT_ID: 'x', MB_GOOGLE_CLIENT_SECRET: 'y', MB_GOOGLE_HOSTED_DOMAIN: 'zz qq vv' },
        'MB_GOOGLE_HOSTED_DOMAIN',
      ],
      [
        { MB_OIDC_ISSUER: 'http://sso.example.com', MB_OIDC_CLIENT_ID: 'x', MB_OIDC_CLIENT_SECRET: 'y' },
        'MB_OIDC_ISSUER',
      ],
      [
        {
          MB_OIDC_ISSUER: 'https://sso.example.com/?x=1',
          MB_OIDC_CLIENT_ID: 'x',
          MB_OIDC_CLIENT_SECRET: 'y',
        },
        'MB_OIDC_ISSUER',
      ],
      [
        {
          MB_OIDC_ISSUER: 'https://i.example.com',
          MB_OIDC_CLIENT_ID: 'x',
          MB_OIDC_CLIENT_SECRET: 'y',
          MB_OIDC_SCOPES: 'email profile',
        },
        'MB_OIDC_SCOPES',
      ],
      [{ MB_CF_ACCESS_TEAM: 'Bad Team!', MB_CF_ACCESS_AUD: 'a'.repeat(64) }, 'MB_CF_ACCESS_TEAM'],
      [{ MB_CF_ACCESS_TEAM: 'harbor-lane', MB_CF_ACCESS_AUD: 'short' }, 'MB_CF_ACCESS_AUD'],
      [
        { MB_GITHUB_CLIENT_ID: 'x', MB_GITHUB_CLIENT_SECRET: 'y', MB_LOGIN_ALLOW_DOMAINS: 'nodot' },
        'MB_LOGIN_ALLOW_DOMAINS',
      ],
      [{ MB_LOGIN_ALLOW_DOMAINS: 'example.com' }, 'MB_LOGIN_ALLOW_DOMAINS'],
      [{ MB_SESSION_IDLE_MINUTES: '4' }, 'MB_SESSION_IDLE_MINUTES'],
      [{ MB_SESSION_IDLE_MINUTES: '1441' }, 'MB_SESSION_IDLE_MINUTES'],
      [{ MB_SESSION_IDLE_MINUTES: '1.5' }, 'MB_SESSION_IDLE_MINUTES'],
      [{ MB_SESSION_MAX_HOURS: '0' }, 'MB_SESSION_MAX_HOURS'],
      [{ MB_SESSION_MAX_HOURS: '169' }, 'MB_SESSION_MAX_HOURS'],
      [{ MB_SESSION_IDLE_MINUTES: '600', MB_SESSION_MAX_HOURS: '5' }, 'MB_SESSION_IDLE_MINUTES'],
    ];
    for (const [env, variable] of cases) {
      const text = message(env);
      expect(text, JSON.stringify(env)).toMatch(new RegExp(`^${variable}:`));
      for (const value of Object.values(env)) if (value.length > 6) expect(text).not.toContain(value);
    }
  });

  it('allows a loopback http issuer only in test mode', () => {
    const env = {
      MB_OIDC_ISSUER: 'http://127.0.0.1:9100',
      MB_OIDC_CLIENT_ID: 'x',
      MB_OIDC_CLIENT_SECRET: 'y',
    };
    expect(message(env)).toMatch(/^MB_OIDC_ISSUER:/);
    expect(parse(env, true).providers).toHaveLength(1);
    expect(message({ ...env, MB_OIDC_ISSUER: 'http://sso.example.com' }, true)).toMatch(/^MB_OIDC_ISSUER:/);
  });
});

describe('assurance settings (ADR-0039)', () => {
  const github = { MB_GITHUB_CLIENT_ID: 'id', MB_GITHUB_CLIENT_SECRET: 'secret' };
  const oidc = {
    MB_OIDC_ISSUER: 'https://id.example.com',
    MB_OIDC_CLIENT_ID: 'id',
    MB_OIDC_CLIENT_SECRET: 'secret',
  };
  it('are off by default', () => {
    expect(parse(github)).toMatchObject({ requireProvenReauth: false, requireAmr: [], requireAcr: [] });
  });

  it('reads comma-separated values', () => {
    const c = parse({ MB_LOGIN_REQUIRE_AMR: 'mfa, hwk', MB_LOGIN_REQUIRE_ACR: 'urn:a:b' });
    expect([c.requireAmr, c.requireAcr]).toEqual([['mfa', 'hwk'], ['urn:a:b']]);
  });

  it.each([
    ['MB_REAUTH_REQUIRE_PROOF', 'yes'],
    ['MB_LOGIN_REQUIRE_AMR', ','],
    ['MB_LOGIN_REQUIRE_ACR', 'two words'],
  ])('refuses %s=%s rather than reading it as off', (name, value) => {
    expect(() => parse({ [name]: value })).toThrow(name);
  });

  it('warns when no enabled provider can satisfy them', () => {
    const proof = { MB_REAUTH_REQUIRE_PROOF: 'true' };
    expect(assuranceWarnings(parse({ ...github, ...proof }))[0]).toContain('no enabled provider can prove');
    expect(assuranceWarnings(parse({ ...github, ...oidc, ...proof }))).toEqual([]);
    expect(assuranceWarnings(parse(github))).toEqual([]);
    expect(assuranceWarnings(parse({ ...github, MB_LOGIN_REQUIRE_AMR: 'mfa' }))[0]).toContain('GitHub');
    const google = { MB_GOOGLE_CLIENT_ID: 'id', MB_GOOGLE_CLIENT_SECRET: 'secret' };
    expect(assuranceWarnings(parse({ ...google, ...proof }))[0]).toContain('only Google');
    expect(assuranceWarnings(parse(proof))).toEqual([]);
  });
});
