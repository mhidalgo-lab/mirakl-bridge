// SPDX-License-Identifier: Apache-2.0
// Sign-in assurance (ADR-0039): what counts as a recent sign-in per provider, the settings that require proof or `amr`
// and `acr` values, and who may start a sign-in. The fake identity provider stands in for all four.
import { describe, expect, it } from 'vitest';
import { ADA, ALL_PROVIDERS, type Browser, type FakePerson, type Panel, panel } from './panel-harness.ts';

const MIN = 60_000;
const gh: FakePerson = { ...ADA, githubId: 7 };

const withEnv = async (extra: Record<string, string>): Promise<Panel> => {
  const p = await panel({ env: { ...ALL_PROVIDERS, ...extra } });
  await p.user('ada@example.com', 'owner', 'Ada Harbor');
  return p;
};

const access = async (p: Panel, b: Browser, query = '', headers: Record<string, string> = {}) =>
  b.fetch(`/auth/start/cf-access${query}`, {
    headers: { 'cf-access-jwt-assertion': await p.idp.accessAssertion(ADA), ...headers },
  });

/** A sensitive action: the form that ends every session, posted with this browser's token. */
async function sensitive(b: Browser) {
  const csrf = /name="_csrf" value="([^"]+)"/.exec((await b.fetch('/account')).text)?.[1] ?? '';
  return b.fetch('/admin/users/end-all-sessions', { method: 'POST', form: { _csrf: csrf, confirm: 'yes' } });
}
const allowed = (location: string | null) => location === '/auth/sign-in?notice=all-ended';

describe('Cloudflare Access needs a recent Access login', () => {
  it('an old login with a fresh assertion signs in but is not recent, and re-authentication offers a logout', async () => {
    const p = await withEnv({});
    const b = p.browser();
    p.idp.switches.accessLoginAgo = 3600;
    expect((await access(p, b)).location).toBe('/account');
    expect((await sensitive(b)).location).toContain('/auth/reauth');

    const page = await b.fetch('/auth/reauth?return=%2Fadmin%2Fusers');
    const back = encodeURIComponent('https://mcp.example.test/auth/reauth?return=%2Fadmin%2Fusers');
    expect(page.text).toContain(`href="/cdn-cgi/access/logout?returnTo=${back}"`);

    // however valid the assertion, the old login is not a re-authentication; the page it lands on does not redirect
    const again = await access(p, b, '?reauth=1&return=%2Fadmin%2Fusers');
    expect(again.location).toBe('/auth/reauth?return=%2Fadmin%2Fusers&stale=1');
    const stale = await b.fetch(again.location ?? '');
    expect(stale.status).toBe(200);
    expect(stale.text).toContain('still holds your earlier login');

    // after a new login at Access it works
    p.idp.switches.accessLoginAgo = 30;
    expect((await access(p, b, '?reauth=1&return=%2Fadmin%2Fusers')).location).toBe('/admin/users');
    expect(allowed((await sensitive(b)).location)).toBe(true);
  });

  for (const failure of ['error', 'no-iat', 'other-email'] as const)
    it(`a login time that cannot be read (${failure}) never counts as recent`, async () => {
      const p = await withEnv({});
      const b = p.browser();
      p.idp.switches.accessIdentity = failure;
      expect((await access(p, b)).location).toBe('/account');
      expect((await sensitive(b)).location).toContain('/auth/reauth');
      expect((await access(p, b, '?reauth=1')).location).toBe('/auth/reauth?return=%2Faccount&stale=1');
    });

  it('sends the assertion only to the team domain, as the CF_Authorization cookie', async () => {
    const p = await withEnv({});
    await access(p, p.browser());
    const call = p.idp.requests.find((r) => r.url.endsWith('/get-identity'));
    expect(call?.url).toBe('https://harbor-lane.cloudflareaccess.com/cdn-cgi/access/get-identity');
    expect(call?.headers['cookie']).toMatch(/^CF_Authorization=[\w.-]+$/);
    expect(await p.everything()).not.toContain(call?.headers['cookie']?.split('=')[1]);
  });

  it('only an Access session gets the Access logout link', async () => {
    const p = await withEnv({});
    const b = p.browser();
    await b.signIn('github', gh);
    p.clock.advance(11 * MIN);
    expect((await b.fetch('/auth/reauth')).text).not.toContain('/cdn-cgi/access/logout');
  });
});

describe('MB_REAUTH_REQUIRE_PROOF', () => {
  const on = { MB_REAUTH_REQUIRE_PROOF: 'true' };

  it('off: GitHub, and Google without auth_time, keep counting a sign-in as recent', async () => {
    for (const provider of ['github', 'google'] as const) {
      const p = await withEnv({});
      const b = p.browser();
      await b.signIn(provider, gh);
      expect(allowed((await sensitive(b)).location), provider).toBe(true);
    }
  });

  it('on: GitHub signs in, but cannot make a sensitive change, and is told what to do instead', async () => {
    const p = await withEnv(on);
    const b = p.browser();
    expect((await b.signIn('github', gh)).location).toBe('/account');
    const refused = await sensitive(b);
    expect(refused.location).toContain('/auth/reauth');
    const page = await b.fetch(refused.location ?? '');
    expect(page.status).toBe(403);
    expect(page.text).toContain('GitHub cannot state that');
    expect(page.text).toContain('command line or the admin API');
    expect(page.text).toContain('action="/auth/sign-out"');
    expect(page.text).not.toContain('/auth/start/');
    // a second round trip does not change it
    await b.signIn('github', gh, { reauth: true });
    expect((await sensitive(b)).location).toContain('/auth/reauth');
  });

  it('on: Google without auth_time is refused with an explanation, never silently accepted', async () => {
    const p = await withEnv(on);
    const b = p.browser();
    await b.signIn('google', ADA);
    expect((await sensitive(b)).location).toContain('/auth/reauth');
    p.idp.switches.noAuthTime = true;
    const back = await b.signIn('google', ADA, { reauth: true });
    expect(back.status).toBe(403);
    expect(back.text).toContain('did not say when you signed in');
    expect((await sensitive(b)).location).toContain('/auth/reauth');
  });

  it('on: Google and generic OpenID Connect with auth_time pass', async () => {
    for (const provider of ['google', 'oidc'] as const) {
      const p = await withEnv(on);
      const b = p.browser();
      await b.signIn(provider, ADA);
      expect((await sensitive(b)).location, provider).toContain('/auth/reauth');
      expect((await b.signIn(provider, ADA, { reauth: true })).location).toBe('/account');
      expect(allowed((await sensitive(b)).location), provider).toBe(true);
    }
  });

  it('on: a recent Access login passes', async () => {
    const p = await withEnv(on);
    const b = p.browser();
    await access(p, b);
    expect(allowed((await sensitive(b)).location)).toBe(true);
  });
});

describe('required amr and acr values', () => {
  const sessions = async (p: Panel) =>
    (await p.storage.sessions.recentForUser((await p.storage.users.byEmail('ada@example.com'))?.id ?? ''))
      .length;

  it('amr: a missing or other value refuses the sign-in and binds nothing', async () => {
    const p = await withEnv({ MB_LOGIN_REQUIRE_AMR: 'mfa, hwk' });
    for (const amr of [undefined, [], ['pwd']]) {
      const res = await p.browser().signIn('oidc', { ...ADA, ...(amr === undefined ? {} : { amr }) });
      expect(res.location).toBe('/auth/sign-in?notice=refused');
    }
    const ada = await p.storage.users.byEmail('ada@example.com');
    expect(await p.storage.identities.byUser(ada?.id ?? '')).toBeUndefined();
    expect(await sessions(p)).toBe(0);
    expect((await p.browser().signIn('oidc', { ...ADA, amr: ['pwd', 'hwk'] })).location).toBe('/account');
  });

  it('acr: asks generic OpenID Connect for it, and checks what comes back', async () => {
    const p = await withEnv({ MB_LOGIN_REQUIRE_ACR: 'urn:example:gold' });
    const start = await p.browser().start('oidc');
    expect(new URL(start.location ?? '').searchParams.get('acr_values')).toBe('urn:example:gold');
    for (const acr of [undefined, 'urn:example:bronze']) {
      const res = await p.browser().signIn('oidc', { ...ADA, ...(acr === undefined ? {} : { acr }) });
      expect(res.location).toBe('/auth/sign-in?notice=refused');
    }
    expect((await p.browser().signIn('oidc', { ...ADA, acr: 'urn:example:gold' })).location).toBe('/account');
  });

  it('a re-authentication that loses the value is refused too (no downgrade)', async () => {
    const p = await withEnv({ MB_LOGIN_REQUIRE_AMR: 'mfa' });
    const b = p.browser();
    await b.signIn('oidc', { ...ADA, amr: ['mfa'] });
    p.clock.advance(11 * MIN);
    expect((await b.signIn('oidc', ADA, { reauth: true })).location).toBe('/auth/sign-in?notice=refused');
    expect((await sensitive(b)).location).toContain('/auth/reauth');
  });

  it('GitHub sends neither, so it is refused; Google is asked for amr', async () => {
    const p = await withEnv({ MB_LOGIN_REQUIRE_AMR: 'mfa' });
    expect((await p.browser().signIn('github', gh)).location).toBe('/auth/sign-in?notice=refused');
    const google = new URL((await p.browser().start('google')).location ?? '');
    expect(JSON.parse(google.searchParams.get('claims') ?? '{}')).toEqual({
      id_token: { amr: { essential: true } },
    });
    const again = new URL((await p.browser().start('google', { reauth: true })).location ?? '');
    expect(Object.keys(JSON.parse(again.searchParams.get('claims') ?? '{}').id_token)).toEqual([
      'auth_time',
      'amr',
    ]);
  });

  it('Access: the amr of the assertion is what counts', async () => {
    const p = await withEnv({ MB_LOGIN_REQUIRE_AMR: 'mfa' });
    expect((await access(p, p.browser())).location).toBe('/auth/sign-in?notice=refused');
    const b = p.browser();
    const res = await b.fetch('/auth/start/cf-access', {
      headers: { 'cf-access-jwt-assertion': await p.idp.accessAssertion({ ...ADA, amr: ['mfa'] }) },
    });
    expect(res.location).toBe('/account');
  });
});

describe('who may start a sign-in (Sec-Fetch-Site)', () => {
  const start = async (site: string | undefined, path = '/auth/start/oidc') => {
    const p = await withEnv({});
    const b = p.browser();
    const res = await b.fetch(path, { headers: site === undefined ? {} : { 'sec-fetch-site': site } });
    return { p, b, res };
  };

  it('same-origin, direct and header-less requests go to the provider', async () => {
    for (const site of ['same-origin', 'none', undefined]) {
      const { res } = await start(site);
      expect(res.status, String(site)).toBe(302);
      expect(res.location).toContain('/authorize?');
    }
  });

  it('another site, sibling hosts included, gets the sign-in page and no provider is called', async () => {
    for (const site of ['cross-site', 'same-site', 'junk']) {
      const { p, res } = await start(site, '/auth/start/oidc?return=%2Fadmin');
      expect([res.status, res.location], site).toEqual([303, '/auth/sign-in?return=%2Fadmin']);
      expect(res.cookies.size).toBe(0);
      expect(p.idp.requests).toHaveLength(0);
    }
    expect((await start('cross-site', '/auth/start/oidc?reauth=1')).res.location).toBe('/auth/reauth');
  });

  it('Access: a cross-site link creates no session, even with a live Access session', async () => {
    const p = await withEnv({});
    const b = p.browser();
    for (const query of ['', '?intent=', `?intent=${'a'.repeat(43)}`]) {
      const res = await access(p, b, query, { 'sec-fetch-site': 'cross-site' });
      expect(res.location).toBe('/auth/sign-in');
      expect(b.session).toBeUndefined();
    }
  });

  it('Access: the page button comes back cross-site through the team domain and still signs in', async () => {
    const p = await withEnv({});
    const b = p.browser();
    const page = await b.fetch('/auth/sign-in');
    const intent = /cf-access\?intent=([\w-]{43})/.exec(page.text)?.[1] ?? '';
    expect(page.cookies.get('__Host-mb_intent')).toContain('HttpOnly; SameSite=Lax');
    // another browser's value is not accepted
    const other = await access(p, p.browser(), `?intent=${intent}`, { 'sec-fetch-site': 'cross-site' });
    expect(other.location).toBe('/auth/sign-in');
    const res = await access(p, b, `?intent=${intent}`, { 'sec-fetch-site': 'cross-site' });
    expect(res.location).toBe('/account');
  });
});
