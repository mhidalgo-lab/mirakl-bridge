// SPDX-License-Identifier: Apache-2.0
// Google, generic OpenID Connect, GitHub and Cloudflare Access against the fake provider: the happy path of each and
// every refusal (wrong iss/aud/nonce, expired, unverified email, alg swap, unknown kid and rotation, oversized,
// redirect, slow). Errors never carry a secret, a code or a token.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createIdentityRuntime,
  type IdentityConfig,
  IdentityError,
  type IdentityErrorCode,
  type IdentityProvider,
  type IdentityProviderId,
  parseIdentityConfig,
  type RedirectIdentityProvider,
} from '../../src/index.ts';
import {
  FAKE_AUD,
  FAKE_CLIENT_ID,
  FAKE_CLIENT_SECRET,
  FAKE_ISSUER,
  FAKE_TEAM,
  FakeIdp,
  type FakePerson,
} from '../harness/fake-idp.ts';

const REDIRECT = (id: string): string => `https://bridge.example.test/auth/callback/${id}`;
const ENV = {
  MB_GOOGLE_CLIENT_ID: FAKE_CLIENT_ID,
  MB_GOOGLE_CLIENT_SECRET: FAKE_CLIENT_SECRET,
  MB_GITHUB_CLIENT_ID: FAKE_CLIENT_ID,
  MB_GITHUB_CLIENT_SECRET: FAKE_CLIENT_SECRET,
  MB_OIDC_ISSUER: FAKE_ISSUER,
  MB_OIDC_CLIENT_ID: FAKE_CLIENT_ID,
  MB_OIDC_CLIENT_SECRET: FAKE_CLIENT_SECRET,
  MB_CF_ACCESS_TEAM: FAKE_TEAM,
  MB_CF_ACCESS_AUD: FAKE_AUD,
};
const T0 = Date.UTC(2026, 11, 16, 12, 0, 0);
const ada: FakePerson = { sub: 'sub-ada', email: 'ada@example.com', name: 'Ada Harbor' };
const messages: string[] = [];

let idp: FakeIdp;
let config: IdentityConfig;
const clock = { now: (): number => Date.now() };
function providers(over: { timeoutMs?: number } = {}): Map<string, IdentityProvider> {
  const rt = createIdentityRuntime(config, { fetch: idp.fetch, clock, testMode: true, ...over });
  return new Map(rt.providers.map((p) => [p.id, p]));
}

const b64url = (b: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(b)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
async function flow(
  p: RedirectIdentityProvider,
  person: FakePerson = ada,
  o: { reauth?: boolean; verifier?: string; issuer?: string } = {},
) {
  const verifier = 'v'.repeat(64);
  const nonce = 'n-nonce-value-0123456789';
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const url = await p.authorizationUrl({
    redirectUri: REDIRECT(p.id),
    state: 'state-0123456789',
    nonce,
    codeChallenge: challenge,
    ...(o.reauth === undefined ? {} : { reauth: o.reauth }),
  });
  const back = new URL(await idp.authorize(url.href, person));
  return p.complete({
    code: back.searchParams.get('code') ?? '',
    redirectUri: REDIRECT(p.id),
    codeVerifier: o.verifier ?? verifier,
    nonce,
    ...(back.searchParams.get('iss') === null ? {} : { issuer: back.searchParams.get('iss') as string }),
  });
}
async function refused(p: Promise<unknown>): Promise<IdentityErrorCode> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(IdentityError);
    messages.push((e as Error).message);
    return (e as IdentityError).code;
  }
  throw new Error('expected a refusal');
}
const redirect = (map: Map<string, IdentityProvider>, id: IdentityProviderId): RedirectIdentityProvider => {
  const p = map.get(id);
  if (p?.kind !== 'redirect') throw new Error(`no redirect provider ${id}`);
  return p;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  idp = new FakeIdp();
  config = parseIdentityConfig(ENV, { testMode: true });
  messages.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  const text = messages.join('\n');
  expect(text).not.toContain(FAKE_CLIENT_SECRET);
  expect(text).not.toMatch(/code-\d|at-\d|gho_|eyJ/);
});

describe('generic OpenID Connect', () => {
  it('signs in with code, PKCE S256, state and nonce, and reads the verified identity', async () => {
    const oidc = redirect(providers(), 'oidc');
    const url = await oidc.authorizationUrl({
      redirectUri: REDIRECT('oidc'),
      state: 's1',
      nonce: 'n1',
      codeChallenge: 'c1',
    });
    expect(url.origin + url.pathname).toBe(`${FAKE_ISSUER}/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: FAKE_CLIENT_ID,
      redirect_uri: REDIRECT('oidc'),
      scope: 'openid email profile',
      state: 's1',
      nonce: 'n1',
      code_challenge: 'c1',
      code_challenge_method: 'S256',
    });
    expect(url.search).not.toContain(FAKE_CLIENT_SECRET);
    expect(await flow(oidc)).toEqual({
      provider: 'oidc',
      subject: `${FAKE_ISSUER}|sub-ada`,
      email: 'ada@example.com',
      emailVerified: true,
      displayName: 'Ada Harbor',
      // the fake issuer states it in every ID token, as many do
      authenticatedAt: Math.floor(T0 / 1000) * 1000,
    });
  });

  it('asks for a fresh login when re-authenticating, and passes auth_time on', async () => {
    const oidc = redirect(providers(), 'oidc');
    const url = await oidc.authorizationUrl({
      redirectUri: REDIRECT('oidc'),
      state: 's',
      nonce: 'n',
      codeChallenge: 'c',
      reauth: true,
    });
    expect(url.searchParams.get('prompt')).toBe('login');
    expect(url.searchParams.get('max_age')).toBe('0');
    const at = Math.floor(T0 / 1000) - 20;
    expect((await flow(oidc, { ...ada, authTime: at })).authenticatedAt).toBe(at * 1000);
  });

  it('forces a fresh login on re-authentication only as far as the provider allows', async () => {
    const oidc = redirect(providers(), 'oidc');
    const google = redirect(providers(), 'google');
    const ask = async (p: RedirectIdentityProvider) =>
      (
        await p.authorizationUrl({
          redirectUri: REDIRECT(p.id),
          state: 's',
          nonce: 'n',
          codeChallenge: 'c',
          reauth: true,
        })
      ).searchParams;
    expect(Object.fromEntries((await ask(oidc)).entries())).toMatchObject({ prompt: 'login', max_age: '0' });
    // Google: max_age=0, and its own prompt stays (login is not a documented Google value)
    expect(Object.fromEntries((await ask(google)).entries())).toMatchObject({
      prompt: 'select_account',
      max_age: '0',
    });
    // an IdP that honours max_age=0 reports auth_time; one that ignores it reports none
    expect((await flow(oidc, ada, { reauth: true })).authenticatedAt).toBe(Math.floor(T0 / 1000) * 1000);
    idp.switches.noAuthTime = true;
    expect((await flow(oidc, ada, { reauth: true })).authenticatedAt).toBeUndefined();
  });

  it('accepts the string "true" for email_verified and lower-cases the address', async () => {
    const oidc = redirect(providers(), 'oidc');
    expect((await flow(oidc, { ...ada, email: 'Ada@Example.COM', emailVerified: 'true' })).email).toBe(
      'ada@example.com',
    );
  });

  it.each<[string, Partial<Parameters<typeof Object.assign>[1]>, IdentityErrorCode]>([
    ['a wrong issuer', { iss: 'https://evil.example.test' }, 'wrong_issuer'],
    ['a wrong audience', { aud: 'someone-else' }, 'wrong_audience'],
    ['several audiences without our azp', { aud: [FAKE_CLIENT_ID, 'other'] }, 'wrong_audience'],
    ['a wrong authorized party', { azp: 'other' }, 'wrong_audience'],
    ['a wrong nonce', { nonce: 'not-the-nonce' }, 'nonce_mismatch'],
    ['a missing nonce', { nonce: null }, 'nonce_mismatch'],
    ['an expired token', { expiresIn: -120 }, 'token_expired'],
    ['a token issued too long ago', { issuedAgo: 3600, expiresIn: 3000 }, 'token_expired'],
    ['an HS256 token (algorithm confusion)', { alg: 'HS256' }, 'invalid_token'],
    ['an unsigned token (alg none)', { alg: 'none' }, 'invalid_token'],
    ['an unknown key id', { kid: 'unknown-kid' }, 'invalid_token'],
    ['an iss parameter of another issuer', { callbackIss: 'https://evil.example.test' }, 'issuer_mismatch'],
    ['a refused code', { tokenError: 400 }, 'idp_error'],
    ['a failing token endpoint', { tokenError: 503 }, 'idp_unavailable'],
    ['no email', { noEmail: true }, 'email_missing'],
    ['an oversized discovery document', { oversized: 'discovery' }, 'idp_unavailable'],
    ['an oversized token answer', { oversized: 'token' }, 'idp_unavailable'],
    ['an oversized key set', { oversized: 'jwks' }, 'idp_unavailable'],
    ['a redirect from discovery', { redirect: 'discovery' }, 'idp_unavailable'],
    ['a redirect from the token endpoint', { redirect: 'token' }, 'idp_unavailable'],
    ['a redirect from the key set', { redirect: 'jwks' }, 'idp_unavailable'],
  ])('refuses %s', async (_name, switches, code) => {
    Object.assign(idp.switches, switches);
    const oidc = redirect(providers(), 'oidc');
    expect(await refused(flow(oidc))).toBe(code);
  });

  it('refuses an unverified email, and a person whose email is not ASCII', async () => {
    const oidc = redirect(providers(), 'oidc');
    expect(await refused(flow(oidc, { ...ada, emailVerified: false }))).toBe('email_unverified');
    const kelvin = String.fromCharCode(0x212a);
    expect(await refused(flow(oidc, { ...ada, email: `ada@exampl${kelvin}.com` }))).toBe('email_missing');
  });

  it('reads the email from userinfo when the token has none, and refuses a userinfo of another subject', async () => {
    const oidc = redirect(providers(), 'oidc');
    idp.switches.emailViaUserinfo = true;
    expect((await flow(oidc)).email).toBe('ada@example.com');
    idp.switches.userinfoSub = 'someone-else';
    expect(await refused(flow(oidc))).toBe('invalid_token');
  });

  it('refuses a wrong PKCE verifier (the provider checks it)', async () => {
    const oidc = redirect(providers(), 'oidc');
    expect(await refused(flow(oidc, ada, { verifier: 'w'.repeat(64) }))).toBe('idp_error');
  });

  it('gives up on a slow provider', async () => {
    vi.useRealTimers();
    idp.switches.delayMs = 400;
    const oidc = redirect(providers({ timeoutMs: 40 }), 'oidc');
    expect(await refused(flow(oidc))).toBe('idp_unavailable');
  });

  it('keeps its keys, refuses an unknown kid inside the cooldown and follows a rotation after it', async () => {
    const oidc = redirect(providers(), 'oidc');
    await flow(oidc); // primes the key cache
    await idp.rotateKeys();
    expect(await refused(flow(oidc))).toBe('invalid_token'); // the new key is unknown and the cooldown has not passed
    vi.setSystemTime(T0 + 31_000);
    expect((await flow(oidc)).subject).toBe(`${FAKE_ISSUER}|sub-ada`);
  });

  it('never calls a host the issuer did not name', async () => {
    const oidc = redirect(providers(), 'oidc');
    await flow(oidc);
    expect(new Set(idp.requests.map((r) => new URL(r.url).host))).toEqual(new Set(['127.0.0.1:9100']));
    expect(idp.requests.every((r) => r.url.startsWith('http://127.0.0.1:9100/'))).toBe(true);
  });
});

describe('Google', () => {
  it('signs in through discovery on the fixed Google hosts', async () => {
    const google = redirect(providers(), 'google');
    const id = await flow(google);
    expect(id).toMatchObject({ provider: 'google', subject: 'sub-ada', email: 'ada@example.com' });
    expect(new Set(idp.requests.map((r) => new URL(r.url).host))).toEqual(
      new Set(['accounts.google.com', 'oauth2.googleapis.com', 'www.googleapis.com']),
    );
    const token = idp.requests.find((r) => r.url.endsWith('/token'));
    expect(token?.headers['authorization']).toMatch(/^Basic /); // the client secret travels in a header, never a URL
    expect(idp.requests.some((r) => r.url.includes(FAKE_CLIENT_SECRET))).toBe(false);
  });

  it('accepts the other spelling of the issuer and enforces the hosted domain on the verified token', async () => {
    const withHd = parseIdentityConfig(
      { ...ENV, MB_GOOGLE_HOSTED_DOMAIN: 'example.com' },
      { testMode: true },
    );
    config = withHd;
    const google = redirect(providers(), 'google');
    const url = await google.authorizationUrl({
      redirectUri: REDIRECT('google'),
      state: 's',
      nonce: 'n',
      codeChallenge: 'c',
    });
    expect(url.searchParams.get('hd')).toBe('example.com');
    expect((await flow(google, { ...ada, hd: 'example.com' })).subject).toBe('sub-ada');
    expect(await refused(flow(google, { ...ada, hd: 'other.example.net' }))).toBe('hd_mismatch');
    expect(await refused(flow(google, ada))).toBe('hd_mismatch'); // no hd claim at all
    idp.switches.iss = 'accounts.google.com';
    expect((await flow(google, { ...ada, hd: 'example.com' })).subject).toBe('sub-ada');
    idp.switches.iss = 'https://accounts.google.com.evil.example';
    expect(await refused(flow(google, { ...ada, hd: 'example.com' }))).toBe('wrong_issuer');
  });
});

describe('GitHub', () => {
  const gh = (): RedirectIdentityProvider => redirect(providers(), 'github');

  it('signs in with code, PKCE and state, and takes the primary verified email', async () => {
    const p = gh();
    const url = await p.authorizationUrl({
      redirectUri: REDIRECT('github'),
      state: 's1',
      nonce: 'unused',
      codeChallenge: 'c1',
    });
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: FAKE_CLIENT_ID,
      state: 's1',
      code_challenge: 'c1',
      code_challenge_method: 'S256',
      scope: 'read:user user:email',
    });
    expect(url.searchParams.has('nonce')).toBe(false);
    expect(await flow(p, { ...ada, githubId: 4242 })).toEqual({
      provider: 'github',
      subject: '4242',
      email: 'ada@example.com',
      emailVerified: true,
      displayName: 'Ada Harbor',
    });
    expect(idp.requests.map((r) => `${r.method} ${new URL(r.url).host}${new URL(r.url).pathname}`)).toEqual([
      'POST github.com/login/oauth/access_token',
      'GET api.github.com/user',
      'GET api.github.com/user/emails',
    ]);
  });

  it('refuses an unverified or missing primary email, and lower-cases an upper-case one', async () => {
    idp.switches.githubPrimaryUnverified = true;
    expect(await refused(flow(gh(), ada))).toBe('email_unverified');
    idp.reset();
    idp.switches.githubNoPrimary = true;
    expect(await refused(flow(gh(), ada))).toBe('email_missing');
    idp.reset();
    idp.switches.githubPrimaryUppercase = true;
    expect((await flow(gh(), ada)).email).toBe('ada@example.com');
  });

  it('refuses a refused code, a wrong verifier and an oversized or redirecting API answer', async () => {
    idp.switches.tokenError = 200;
    expect(await refused(flow(gh(), ada))).toBe('idp_error');
    idp.reset();
    expect(await refused(flow(gh(), ada, { verifier: 'x'.repeat(64) }))).toBe('idp_error');
    idp.reset();
    idp.switches.oversized = 'github-user';
    expect(await refused(flow(gh(), ada))).toBe('idp_unavailable');
    idp.reset();
    idp.switches.redirect = 'github-user';
    expect(await refused(flow(gh(), ada))).toBe('idp_unavailable');
  });

  it('only calls github.com and api.github.com', async () => {
    await flow(gh());
    expect(new Set(idp.requests.map((r) => new URL(r.url).host))).toEqual(
      new Set(['github.com', 'api.github.com']),
    );
  });
});

describe('Cloudflare Access', () => {
  const access = (): Extract<IdentityProvider, { kind: 'header' }> => {
    const p = providers().get('cf-access');
    if (p?.kind !== 'header') throw new Error('no cf-access provider');
    return p;
  };
  const headers = async (over: Partial<FakePerson> = {}): Promise<Headers> =>
    new Headers({ 'cf-access-jwt-assertion': await idp.accessAssertion({ ...ada, ...over }) });

  it('verifies the assertion against the team certs and the AUD tag', async () => {
    const out = await access().verify(await headers());
    expect(out).toMatchObject({
      provider: 'cf-access',
      subject: `${FAKE_TEAM}|sub-ada`,
      email: 'ada@example.com',
      emailVerified: true,
    });
    expect(out.authenticatedAt).toBe(Math.floor(T0 / 1000) * 1000);
    expect(idp.requests.map((r) => new URL(r.url).pathname).sort()).toEqual([
      '/cdn-cgi/access/certs',
      '/cdn-cgi/access/get-identity',
    ]);
    for (const r of idp.requests) expect(new URL(r.url).host).toBe(`${FAKE_TEAM}.cloudflareaccess.com`);
  });

  it.each<[string, Parameters<typeof Object.assign>[1], IdentityErrorCode]>([
    ['a wrong audience', { aud: ['b'.repeat(64)] }, 'wrong_audience'],
    ['a wrong issuer', { iss: 'https://other.cloudflareaccess.com' }, 'wrong_issuer'],
    ['an expired assertion', { expiresIn: -120 }, 'token_expired'],
    ['an HS256 assertion', { alg: 'HS256' }, 'invalid_token'],
    ['an unsigned assertion', { alg: 'none' }, 'invalid_token'],
    ['a service token (no email)', { accessNoEmail: true }, 'email_missing'],
    ['a non-application assertion', { accessType: 'service' }, 'invalid_token'],
    ['an oversized key set', { oversized: 'jwks' }, 'idp_unavailable'],
    ['a redirect from the certs', { redirect: 'jwks' }, 'idp_unavailable'],
  ])('refuses %s', async (_name, switches, code) => {
    Object.assign(idp.switches, switches);
    expect(await refused(access().verify(await headers()))).toBe(code);
  });

  it('refuses a request without the header, with an empty one, or with garbage', async () => {
    expect(await refused(access().verify(new Headers()))).toBe('missing_assertion');
    expect(await refused(access().verify(new Headers({ 'cf-access-jwt-assertion': '  ' })))).toBe(
      'missing_assertion',
    );
    expect(await refused(access().verify(new Headers({ 'cf-access-jwt-assertion': 'not.a.jwt' })))).toBe(
      'invalid_token',
    );
    expect(
      await refused(access().verify(new Headers({ 'cf-access-jwt-assertion': 'x'.repeat(20_000) }))),
    ).toBe('invalid_token');
  });
});

describe('what a sign-in proves (ADR-0039)', () => {
  const header = async (over: Partial<FakePerson> = {}) =>
    new Headers({ 'cf-access-jwt-assertion': await idp.accessAssertion({ ...ada, ...over }) });
  const access = (): Extract<IdentityProvider, { kind: 'header' }> => {
    const p = providers().get('cf-access');
    if (p?.kind !== 'header') throw new Error('no cf-access provider');
    return p;
  };

  it('Access reports the login of get-identity, not the iat of the assertion', async () => {
    idp.switches.accessLoginAgo = 7200;
    const who = await access().verify(await header({ amr: ['mfa'] }));
    expect(Math.abs(Date.now() - 7_200_000 - (who.authenticatedAt ?? 0))).toBeLessThan(5_000);
    expect(who.amr).toEqual(['mfa']);
  });

  it('Access reports none when the endpoint fails, answers junk or names someone else', async () => {
    for (const how of ['error', 'no-iat', 'other-email'] as const) {
      idp.switches.accessIdentity = how;
      expect((await access().verify(await header())).authenticatedAt, how).toBeUndefined();
    }
    delete idp.switches.accessIdentity;
    idp.switches.accessLoginAgo = -3600; // a login in the future
    expect((await access().verify(await header())).authenticatedAt).toBeUndefined();
  });

  it('names why there is no login time, a timeout included, and nothing of the answer', async () => {
    const rt = createIdentityRuntime(config, {
      clock,
      testMode: true,
      timeoutMs: 20,
      fetch: (url, init) =>
        url.endsWith('/get-identity')
          ? new Promise((_ok, fail) => init?.signal?.addEventListener('abort', () => fail(new Error('x'))))
          : idp.fetch(url, init),
    });
    const p = rt.providers.find((x) => x.id === 'cf-access');
    if (p?.kind !== 'header') throw new Error('no cf-access provider');
    const who = await p.verify(await header());
    expect([who.authenticatedAt, who.authTimeFailure]).toEqual([undefined, 'timeout']);
  });

  it('OpenID Connect passes amr and acr on only when the token carries them', async () => {
    const oidc = providers().get('oidc') as RedirectIdentityProvider;
    const who = await flow(oidc, { ...ada, amr: ['pwd', 'otp'], acr: '2' });
    expect([who.amr, who.acr]).toEqual([['pwd', 'otp'], '2']);
    const none = await flow(oidc, ada);
    expect([none.amr, none.acr]).toEqual([undefined, undefined]);
  });
});
