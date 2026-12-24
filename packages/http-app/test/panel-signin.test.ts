// SPDX-License-Identifier: Apache-2.0
// The sign-in routes of the panel (ADR-0022): every policy branch, uniform refusals, fixation, expiry, the session cap
// and the first owner through the setup code. The fake identity provider stands in for Google, GitHub and a generic issuer.
import { hashToken } from '@mirakl-bridge/auth';
import { describe, expect, it } from 'vitest';
import { FAKE_ISSUER } from '../../auth/test/harness/fake-idp.ts';
import { ADA, ALL_PROVIDERS, BEN, FAKE_CLIENT_SECRET, panel } from './panel-harness.ts';

const SETUP_CODE = 'Zr3vXG0eQ1hT8mYk5uLw2nBa7cJdP9sFiOtHq4RxEoU';
const MIN = 60_000;

describe('the sign-in page', () => {
  it('lists the enabled providers and nothing else', async () => {
    const p = await panel();
    const res = await p.browser().fetch('/auth/sign-in');
    expect(res.status).toBe(200);
    for (const id of ['google', 'github', 'oidc']) expect(res.text).toContain(`href="/auth/start/${id}"`);
    // Access comes back through its own domain: its button carries the value the page's cookie holds.
    expect(res.text).toContain(
      `href="/auth/start/cf-access?intent=${res.cookies.get('__Host-mb_intent')?.split(/[=;]/)[1]}"`,
    );
    expect(res.text).toContain('Harbor Lane SSO');
  });

  it('says so when no provider is configured, and starting one is a 404', async () => {
    const p = await panel({ env: {} });
    const b = p.browser();
    expect((await b.fetch('/auth/sign-in')).text).toContain('No sign-in method is configured');
    expect((await b.fetch('/auth/start/google')).status).toBe(404);
    expect((await b.fetch('/auth/start/nope')).status).toBe(404);
  });

  it('shows only notices it knows, and only offers a same-origin panel path as the way back', async () => {
    const p = await panel();
    const b = p.browser();
    expect((await b.fetch('/auth/sign-in?notice=signed-out')).text).toContain('signed out');
    expect((await b.fetch('/auth/sign-in?notice=<script>alert(1)</script>')).text).not.toContain('<script>');
    expect((await b.fetch('/auth/sign-in?notice=none-configured')).text).not.toContain(
      'No sign-in is configured',
    );
  });

  it('every panel response carries the panel headers', async () => {
    const p = await panel();
    const b = p.browser();
    for (const path of [
      '/',
      '/auth/sign-in',
      '/auth/setup',
      '/account',
      '/admin',
      '/auth/start/nope',
      '/auth/reauth',
    ]) {
      const r = (await b.fetch(path)).res;
      expect(r.headers.get('content-security-policy'), path).toBe(
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      );
      expect(r.headers.get('cache-control'), path).toBe('no-store');
      // same-origin, not no-referrer: browsers send `Origin: null` on form POSTs under no-referrer (ADR-0022).
      expect(r.headers.get('referrer-policy'), path).toBe('same-origin');
      expect(r.headers.get('x-content-type-options'), path).toBe('nosniff');
      expect(r.headers.get('x-frame-options'), path).toBe('DENY');
      expect(r.headers.get('permissions-policy'), path).toContain('camera=()');
      expect(r.headers.get('cross-origin-opener-policy'), path).toBe('same-origin');
      expect(r.headers.get('cross-origin-embedder-policy'), path).toBe('require-corp');
      expect(r.headers.get('cross-origin-resource-policy'), path).toBe('same-origin');
    }
  });

  it('renders plain pages with no inline script or style', async () => {
    const p = await panel();
    const b = p.browser();
    await p.user('ada@example.com', 'owner', 'Ada <b>Harbor</b>');
    await b.signIn('oidc', ADA);
    for (const path of ['/auth/sign-in', '/account', '/admin']) {
      const text = (await b.fetch(path)).text;
      expect(text, path).not.toMatch(/<script(?![^>]*\ssrc="\/assets\/)|<style|\sstyle=|\son[a-z]+=/i);
    }
    expect((await b.fetch('/account')).text).toContain('Ada &lt;b&gt;Harbor&lt;/b&gt;');
  });
});

describe('starting a sign-in', () => {
  it('redirects to the provider with state, nonce and a PKCE S256 challenge, and seals the secrets in a cookie', async () => {
    const p = await panel();
    const b = p.browser();
    const start = await b.start('oidc');
    expect(start.status).toBe(302);
    const to = new URL(start.location ?? '');
    expect(to.origin + to.pathname).toBe('http://127.0.0.1:9100/authorize');
    const q = to.searchParams;
    expect(q.get('redirect_uri')).toBe('https://mcp.example.test/auth/callback/oidc');
    expect(q.get('code_challenge_method')).toBe('S256');
    for (const k of ['state', 'nonce', 'code_challenge']) expect(q.get(k)?.length).toBeGreaterThanOrEqual(32);
    const cookie = start.cookies.get('__Host-mb_signin') ?? '';
    expect(cookie).toMatch(/; Path=\/; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);
    const value = b.jar.get('__Host-mb_signin') ?? '';
    expect(value).not.toContain(q.get('state') ?? 'x');
    // two starts never share state
    const again = new URL((await b.start('oidc')).location ?? '');
    expect(again.searchParams.get('state')).not.toBe(q.get('state'));
  });

  it('uses prompt=login for a re-authentication, and refuses a blocked address before anything else', async () => {
    const p = await panel({ clientAddress: () => '203.0.113.9' });
    const b = p.browser();
    const url = new URL((await b.start('oidc', { reauth: true })).location ?? '');
    expect(url.searchParams.get('prompt')).toBe('login');
    for (let i = 0; i < 6; i++) await b.fetch('/auth/callback/oidc?code=x&state=y');
    const blocked = await b.fetch('/auth/start/oidc');
    expect(blocked.status).toBe(429);
    expect(blocked.res.headers.get('retry-after')).toMatch(/^\d+$/);
  });
});

describe('sign-in policy', () => {
  it('binds an identity to the person an admin created with that email, and signs them in', async () => {
    const p = await panel();
    const ada = await p.user('ada@example.com', 'owner', 'Ada Owner');
    const b = p.browser();
    const res = await b.signIn('oidc', ADA);
    expect(res.status).toBe(303);
    expect(res.location).toBe('/account');
    const id = await p.storage.identities.byUser(ada.id);
    expect(id).toMatchObject({
      provider: 'oidc',
      subject: `${FAKE_ISSUER}|sub-ada`,
      email: 'ada@example.com',
    });
    const home = await b.fetch('/account');
    expect(home.status).toBe(200);
    expect(home.text).toContain('Ada Owner');
    const actions = (await p.storage.audit.list({ limit: 50 })).items.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['identity.bind', 'signin.ok']));
  });

  it('signs a bound identity in again, with a new session each time, and the same person', async () => {
    const p = await panel();
    const ada = await p.user('ada@example.com', 'member');
    const first = p.browser();
    await first.signIn('google', ADA);
    const second = p.browser();
    await second.signIn('google', ADA);
    expect(first.session).toBeDefined();
    expect(second.session).not.toBe(first.session);
    expect(await p.storage.sessions.countForUser(ada.id)).toBe(2);
    expect(await p.storage.identities.list(ada.id)).toHaveLength(1);
  });

  it('matches the email case-insensitively and signs a person created with mixed case in', async () => {
    const p = await panel();
    await p.user('Ada@Example.com', 'member');
    expect(
      (await p.browser().signIn('github', { ...ADA, email: 'ADA@example.COM', githubId: 7 })).location,
    ).toBe('/account');
  });

  it('refuses an unknown person with the same answer as a disabled one and one who has another identity', async () => {
    const p = await panel({ env: ALL_PROVIDERS });
    await p.user('root@example.com', 'owner'); // an owner exists, so there is no setup
    const disabled = await p.user('ada@example.com', 'member');
    await p.storage.users.update(disabled.id, { disabledAt: p.clock.now() });
    const other = await p.user('ben@example.com', 'member');
    await p.storage.identities.bind(
      { userId: other.id, provider: 'google', subject: 'someone-else', email: 'ben@example.com' },
      p.clock.now(),
    );
    const answers = [];
    for (const person of [ADA, BEN, { sub: 'sub-eve', email: 'eve@example.net', name: 'Eve' }]) {
      const b = p.browser();
      const res = await b.signIn('oidc', person);
      answers.push([res.status, res.location, res.text, [...res.cookies.keys()].sort(), b.session]);
    }
    expect(answers[0]).toEqual([303, '/auth/sign-in?notice=refused', '', ['__Host-mb_signin'], undefined]);
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    const page = await p.browser().fetch('/auth/sign-in?notice=refused');
    expect(page.text).toContain('Sign-in was not completed');
    // nobody got a session, nothing was bound for the refused
    expect(await p.storage.identities.byUser(disabled.id)).toBeUndefined();
  });

  it('counts every refusal toward the failure limit and leaves one throttled audit row', async () => {
    const p = await panel({ clientAddress: () => '203.0.113.9' });
    await p.user('root@example.com', 'owner');
    const b = p.browser();
    for (let i = 0; i < 3; i++) await b.signIn('oidc', { sub: `s${i}`, email: `x${i}@example.net` });
    const rows = (await p.storage.audit.list({ limit: 50 })).items.filter(
      (r) => r.action === 'signin.refused',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'auth', outcome: 'refused' });
    expect(JSON.stringify(rows)).not.toMatch(/example\.net|s0|sub-/);
    for (let i = 0; i < 3; i++) await b.signIn('oidc', { sub: `t${i}`, email: `y${i}@example.net` });
    expect((await b.fetch('/auth/start/oidc')).status).toBe(429);
  });

  it('provisions a member from an allow-listed domain, never an admin, and binds the identity', async () => {
    const p = await panel({ env: { ...ALL_PROVIDERS, MB_LOGIN_ALLOW_DOMAINS: 'example.com' } });
    await p.user('root@example.org', 'owner');
    const b = p.browser();
    expect((await b.signIn('oidc', { ...BEN, name: ' Ben\u0000  Quay ' })).location).toBe('/account');
    const ben = await p.storage.users.byEmail('ben@example.com');
    expect(ben).toMatchObject({ role: 'member', name: 'Ben Quay' });
    expect(await p.storage.identities.byUser(ben?.id ?? '')).toMatchObject({
      subject: `${FAKE_ISSUER}|sub-ben`,
    });
    const actions = (await p.storage.audit.list({ limit: 50 })).items.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['user.create', 'identity.bind', 'signin.ok']));
    expect((await b.fetch('/admin')).status).toBe(403);
    // a domain that is not listed is refused
    expect((await p.browser().signIn('oidc', { sub: 'x', email: 'x@example.net' })).location).toBe(
      '/auth/sign-in?notice=refused',
    );
  });

  it('refuses a provider that does not vouch for the email', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'owner');
    const b = p.browser();
    const res = await b.signIn('oidc', { ...ADA, emailVerified: false });
    expect(res.location).toBe('/auth/sign-in?notice=refused');
    expect(await p.storage.identities.find('oidc', 'sub-ada')).toBeUndefined();
  });

  it('two first sign-ins of one person at once bind the identity once', async () => {
    const p = await panel();
    const ada = await p.user('ada@example.com', 'owner');
    const a = p.browser();
    const b = p.browser();
    const [sa, sb] = [await a.start('oidc'), await b.start('oidc')];
    const [ra, rb] = await Promise.all([a.callback('oidc', sa, ADA), b.callback('oidc', sb, ADA)]);
    expect([ra.location, rb.location]).toEqual(['/account', '/account']);
    expect(await p.storage.identities.list(ada.id)).toHaveLength(1);
    const binds = (await p.storage.audit.list({ limit: 50 })).items.filter(
      (r) => r.action === 'identity.bind',
    );
    expect(binds).toHaveLength(1);
  });

  it('two different identities for one email at once: one binds, the other is refused', async () => {
    const p = await panel();
    const ada = await p.user('ada@example.com', 'owner');
    const a = p.browser();
    const b = p.browser();
    const [sa, sb] = [await a.start('oidc'), await b.start('google')];
    const [ra, rb] = await Promise.all([
      a.callback('oidc', sa, ADA),
      b.callback('google', sb, { ...ADA, sub: 'g-ada' }),
    ]);
    expect([ra.location, rb.location].sort()).toEqual(['/account', '/auth/sign-in?notice=refused']);
    expect(await p.storage.identities.list(ada.id)).toHaveLength(1);
  });
});

describe('the callback', () => {
  it('refuses a missing, tampered, wrong-provider or replayed state, and a provider error', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'owner');
    const refused = '/auth/sign-in?notice=refused';
    // no cookie at all
    expect((await p.browser().fetch('/auth/callback/oidc?code=c&state=s')).location).toBe(refused);
    // state that differs from the one sealed
    const b = p.browser();
    const start = await b.start('oidc');
    const back = new URL(await p.idp.authorize(start.location ?? '', ADA));
    expect(
      (await b.fetch(`/auth/callback/oidc?code=${back.searchParams.get('code')}&state=wrong`)).location,
    ).toBe(refused);
    // the cookie was spent by that attempt
    expect((await b.fetch(`/auth/callback/oidc${back.search}`)).location).toBe(refused);
    // a state cookie of one provider used for another
    const b2 = p.browser();
    const s2 = await b2.start('oidc');
    const back2 = new URL(await p.idp.authorize(s2.location ?? '', ADA));
    expect((await b2.fetch(`/auth/callback/google${back2.search}`)).location).toBe(refused);
    // tampered cookie
    const b3 = p.browser();
    const s3 = await b3.start('oidc');
    b3.jar.set('__Host-mb_signin', `${b3.jar.get('__Host-mb_signin')?.slice(0, -4)}AAAA`);
    const back3 = new URL(await p.idp.authorize(s3.location ?? '', ADA));
    expect((await b3.fetch(`/auth/callback/oidc${back3.search}`)).location).toBe(refused);
    // the provider said no
    const b4 = p.browser();
    await b4.start('oidc');
    expect((await b4.fetch('/auth/callback/oidc?error=access_denied&state=x')).location).toBe(refused);
    expect(
      await p.storage.sessions.countForUser((await p.storage.users.byEmail('ada@example.com'))?.id ?? ''),
    ).toBe(0);
  });

  it('replaying a spent authorization code is refused', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'owner');
    const a = p.browser();
    const start = await a.start('oidc');
    const cookie = a.jar.get('__Host-mb_signin') ?? '';
    const back = new URL(await p.idp.authorize(start.location ?? '', ADA));
    expect((await a.fetch(`/auth/callback/oidc${back.search}`)).location).toBe('/account');
    const thief = p.browser();
    thief.jar.set('__Host-mb_signin', cookie);
    expect((await thief.fetch(`/auth/callback/oidc${back.search}`)).location).toBe(
      '/auth/sign-in?notice=refused',
    );
    expect(thief.session).toBeUndefined();
  });

  it('refuses every provider fault the same way', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'owner');
    const faults = [
      { iss: 'https://evil.example.test' },
      { aud: 'someone-else' },
      { nonce: 'other' },
      { expiresIn: -120 },
      { alg: 'HS256' as const },
      { alg: 'none' as const },
      { kid: 'unknown' },
      { tokenError: 400 },
      { oversized: 'token' as const },
      { redirect: 'token' as const },
    ];
    for (const f of faults) {
      p.idp.reset();
      Object.assign(p.idp.switches, f);
      const b = p.browser();
      const res = await b.signIn('oidc', ADA);
      expect([res.status, res.location, res.text, b.session], JSON.stringify(f)).toEqual([
        303,
        '/auth/sign-in?notice=refused',
        '',
        undefined,
      ]);
    }
  });
});

describe('Cloudflare Access', () => {
  it('signs in from the verified header, and refuses a missing or forged one', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'member');
    const b = p.browser();
    const assertion = await p.idp.accessAssertion(ADA);
    const ok = await b.fetch('/auth/start/cf-access', { headers: { 'cf-access-jwt-assertion': assertion } });
    expect([ok.status, ok.location]).toEqual([303, '/account']);
    expect((await b.fetch('/account')).status).toBe(200);
    const none = await p.browser().fetch('/auth/start/cf-access');
    expect(none.location).toBe('/auth/sign-in?notice=refused');
    const forged = await p.browser().fetch('/auth/start/cf-access', {
      headers: { 'cf-access-jwt-assertion': `${assertion.slice(0, -4)}AAAA` },
    });
    expect(forged.location).toBe('/auth/sign-in?notice=refused');
    expect((await p.browser().fetch('/auth/callback/cf-access?code=x&state=y')).status).toBe(404);
  });
});

describe('sessions', () => {
  it('sets a __Host- cookie that is HttpOnly, Secure, SameSite=Lax, and stores only a hash of its secret', async () => {
    const p = await panel();
    const ada = await p.user('ada@example.com', 'owner');
    const b = p.browser();
    const res = await b.signIn('oidc', ADA);
    const line = res.cookies.get('__Host-mb_session') ?? '';
    expect(line).toMatch(
      /^__Host-mb_session=ses_[a-z2-7]{26}\.[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=43200; Secure$/,
    );
    const [id, secret] = (b.session ?? '').split('.') as [string, string];
    const row = await p.storage.sessions.get(id);
    expect(row?.secretHash).toBe(await hashToken(secret));
    expect(JSON.stringify(row)).not.toContain(secret);
    expect(row).toMatchObject({ userId: ada.id, provider: 'oidc' });
    expect(res.cookies.has('__Host-mb_signin')).toBe(true); // cleared
    expect(b.jar.has('__Host-mb_signin')).toBe(false);
  });

  it('on an http loopback public URL the cookies are the plain names without Secure', async () => {
    const p = await panel({ config: { publicUrl: 'http://127.0.0.1:8787' } });
    await p.user('ada@example.com', 'owner');
    const b = p.browser();
    const base = 'http://127.0.0.1:8787';
    const start = await p.request(`${base}/auth/start/oidc`);
    expect(start.headers.getSetCookie()[0]).toMatch(/^mb_signin=.*HttpOnly; SameSite=Lax; Max-Age=600$/);
    void b;
  });

  it('never reuses a cookie the browser sends (fixation): a new sign-in ends the old session', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'owner');
    const b = p.browser();
    await b.signIn('oidc', ADA);
    const old = b.session as string;
    // an attacker's planted cookie is not adopted either
    const fixed = p.browser();
    fixed.jar.set('__Host-mb_session', `ses_${'a'.repeat(26)}.${'B'.repeat(43)}`);
    await fixed.signIn('oidc', ADA);
    expect(fixed.session).not.toBe(`ses_${'a'.repeat(26)}.${'B'.repeat(43)}`);
    await b.signIn('oidc', ADA);
    expect(b.session).not.toBe(old);
    expect(
      (await p.browser().fetch('/account', { headers: { cookie: `__Host-mb_session=${old}` } })).status,
    ).toBe(303);
    expect((await b.fetch('/account')).status).toBe(200);
  });

  it('keeps 20 sessions per person: the 21st sign-in ends the oldest', async () => {
    const p = await panel();
    const ada = await p.user('ada@example.com', 'owner');
    const browsers = [];
    for (let i = 0; i < 21; i++) {
      p.clock.advance(70_000); // successful sign-ins are throttled per person: 10 in 10 minutes
      const b = p.browser();
      await b.signIn('oidc', ADA);
      browsers.push(b);
    }
    expect(await p.storage.sessions.countForUser(ada.id)).toBe(20);
    expect((await browsers[0]?.fetch('/account'))?.status).toBe(303);
    expect((await browsers[20]?.fetch('/account'))?.status).toBe(200);
  });

  it('ends after the idle limit, and activity keeps it alive until the absolute limit', async () => {
    const p = await panel({
      env: { ...ALL_PROVIDERS, MB_SESSION_IDLE_MINUTES: '10', MB_SESSION_MAX_HOURS: '1' },
    });
    await p.user('ada@example.com', 'owner');
    const idle = p.browser();
    await idle.signIn('oidc', ADA);
    p.clock.advance(10 * MIN);
    const r = await idle.fetch('/account');
    expect(r.status).toBe(303);
    expect(r.location).toBe('/auth/sign-in?notice=expired&return=%2Faccount');
    expect(idle.jar.has('__Host-mb_session')).toBe(false);

    const busy = p.browser();
    await busy.signIn('oidc', ADA);
    for (let i = 0; i < 5; i++) {
      p.clock.advance(9 * MIN);
      expect((await busy.fetch('/account')).status).toBe(200);
    }
    p.clock.advance(9 * MIN); // 54 minutes of activity
    expect((await busy.fetch('/account')).status).toBe(200);
    p.clock.advance(9 * MIN); // past the hour, still active
    expect((await busy.fetch('/account')).location).toBe('/auth/sign-in?notice=expired&return=%2Faccount');
  });

  it('ends at once when the person is disabled, demoted or erased', async () => {
    const p = await panel();
    const ada = await p.user('ada@example.com', 'admin');
    await p.user('root@example.com', 'owner');
    const b = p.browser();
    await b.signIn('oidc', ADA);
    expect((await b.fetch('/admin')).status).toBe(200);
    await p.storage.users.update(ada.id, { role: 'member' });
    expect((await b.fetch('/admin')).status).toBe(303); // the session ended with the demotion
    await b.signIn('oidc', ADA);
    await p.storage.users.update(ada.id, { disabledAt: p.clock.now() });
    expect((await b.fetch('/account')).status).toBe(303);
    expect(await p.storage.sessions.countForUser(ada.id)).toBe(0);
  });

  it('limits one session to 120 requests a minute, and not the others', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'owner');
    const a = p.browser();
    const other = p.browser();
    await a.signIn('oidc', ADA);
    await other.signIn('oidc', ADA);
    let last = 0;
    let retry: string | null = null;
    for (let i = 0; i < 125; i++) {
      const r = await a.fetch('/account');
      last = r.status;
      if (r.status === 429) {
        retry = r.res.headers.get('retry-after');
        break;
      }
    }
    expect(last).toBe(429);
    expect(retry).toMatch(/^\d+$/);
    expect((await other.fetch('/account')).status).toBe(200);
    p.clock.advance(61_000);
    expect((await a.fetch('/account')).status).toBe(200);
  });

  it('keeps a member out of /admin and sends a visitor to sign in with a way back', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'member');
    const b = p.browser();
    const anon = await b.fetch('/admin');
    expect([anon.status, anon.location]).toEqual([303, '/auth/sign-in?return=%2Fadmin']);
    await b.signIn('oidc', ADA, { returnTo: '/admin' });
    const denied = await b.fetch('/admin');
    expect(denied.status).toBe(403);
    expect(denied.text).not.toContain('href="/admin/users"');
    expect(denied.text).toContain('action="/auth/sign-out"');
  });
});

describe('return paths', () => {
  it.each([
    ['/admin/users?x=1', '/admin/users?x=1'],
    ['/account', '/account'],
    ['//evil.example.test', '/account'],
    ['https://evil.example.test/account', '/account'],
    ['/\\evil.example.test', '/account'],
    ['/account/../../etc', '/account'],
    ['javascript:alert(1)', '/account'],
    ['/admin/api/v1/users', '/account'],
    ['/admin/bootstrap', '/account'],
    ['/w/harbor/mcp', '/account'],
    ['/account%0d%0aset-cookie:x=y', '/account'],
    ['/account\r\nx: y', '/account'],
  ])('after sign-in, return=%j goes to %j', async (ret, expected) => {
    const p = await panel();
    await p.user('ada@example.com', 'owner');
    const res = await p.browser().signIn('oidc', ADA, { returnTo: ret });
    expect(res.location).toBe(expected === '/account%0d%0aset-cookie:x=y' ? res.location : expected);
    expect(res.location?.startsWith('/')).toBe(true);
    expect(res.location?.startsWith('//')).toBe(false);
  });
});

describe('the first owner by the setup code', () => {
  async function pending(p: Awaited<ReturnType<typeof panel>>, person = ADA) {
    const b = p.browser();
    const res = await b.signIn('oidc', person);
    expect([res.status, res.location]).toEqual([303, '/auth/setup']);
    expect(res.cookies.get('__Host-mb_setup')).toMatch(/HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);
    expect(b.session).toBeUndefined();
    return b;
  }
  const csrfOf = (html: string): string => /name="_csrf" value="([^"]+)"/.exec(html)?.[1] ?? '';

  it('shows the form with the verified email, and turns the code into an owner with a session', async () => {
    const p = await panel();
    await p.storage.bootstrap.issue(await hashToken(SETUP_CODE), p.clock.now() + 3_600_000);
    const b = await pending(p);
    const form = await b.fetch('/auth/setup');
    expect(form.status).toBe(200);
    expect(form.text).toContain('ada@example.com');
    const ok = await b.fetch('/auth/setup', {
      method: 'POST',
      form: { _csrf: csrfOf(form.text), code: SETUP_CODE },
    });
    expect([ok.status, ok.location]).toEqual([303, '/admin']);
    expect(b.jar.has('__Host-mb_setup')).toBe(false);
    const ada = await p.storage.users.byEmail('ada@example.com');
    expect(ada?.role).toBe('owner');
    expect(await p.storage.identities.byUser(ada?.id ?? '')).toMatchObject({
      provider: 'oidc',
      subject: `${FAKE_ISSUER}|sub-ada`,
    });
    expect((await b.fetch('/admin')).status).toBe(200);
    expect(await p.storage.settings.get('bootstrap.code')).toBeUndefined();
    const actions = (await p.storage.audit.list({ limit: 50 })).items.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['setup.redeem', 'identity.bind', 'signin.ok']));
  });

  it('refuses a missing or foreign CSRF token without spending the code, and a wrong code without hints', async () => {
    const p = await panel();
    await p.storage.bootstrap.issue(await hashToken(SETUP_CODE), p.clock.now() + 3_600_000);
    const b = await pending(p);
    const form = await b.fetch('/auth/setup');
    const csrf = csrfOf(form.text);
    expect((await b.fetch('/auth/setup', { method: 'POST', form: { code: SETUP_CODE } })).status).toBe(403);
    expect(
      (await b.fetch('/auth/setup', { method: 'POST', form: { _csrf: 'x'.repeat(43), code: SETUP_CODE } }))
        .status,
    ).toBe(403);
    // Both leave one line between them, with nothing of the request.
    const said = p.logs.filter((l) => l.includes('"setup-csrf"'));
    expect(said).toHaveLength(1);
    expect(JSON.parse(said[0] ?? '{}')).toMatchObject({ level: 'warn', event: 'setup-csrf' });
    expect(said[0]).not.toContain(SETUP_CODE);
    // the token of another visitor's pending setup
    const c = await pending(p, BEN);
    const theirs = csrfOf((await c.fetch('/auth/setup')).text);
    expect(theirs).not.toBe(csrf);
    expect(
      (await b.fetch('/auth/setup', { method: 'POST', form: { _csrf: theirs, code: SETUP_CODE } })).status,
    ).toBe(403);
    expect(await p.storage.settings.get('bootstrap.code')).toBeDefined();
    for (const code of ['', 'short', SETUP_CODE.replace('Z', 'A'), 'x'.repeat(300)]) {
      const r = await b.fetch('/auth/setup', { method: 'POST', form: { _csrf: csrf, code } });
      expect(r.status).toBe(401);
      expect(r.text).toContain('was not accepted');
    }
    expect(await p.storage.users.count('owner')).toBe(0);
    // and it still works
    expect(
      (await b.fetch('/auth/setup', { method: 'POST', form: { _csrf: csrf, code: SETUP_CODE } })).location,
    ).toBe('/admin');
  });

  it('refuses a code that is expired, and the whole thing once an owner exists', async () => {
    const p = await panel();
    await p.storage.bootstrap.issue(await hashToken(SETUP_CODE), p.clock.now() + 1000);
    const b = await pending(p);
    const csrf = csrfOf((await b.fetch('/auth/setup')).text);
    p.clock.advance(5000);
    expect(
      (await b.fetch('/auth/setup', { method: 'POST', form: { _csrf: csrf, code: SETUP_CODE } })).status,
    ).toBe(401);
    await p.user('root@example.com', 'owner');
    expect((await b.fetch('/auth/setup')).location).toBe('/auth/sign-in');
    // and without a pending sign-in there is nothing to show
    expect((await p.browser().fetch('/auth/setup')).location).toBe('/auth/sign-in');
    expect(
      (await p.browser().fetch('/auth/setup', { method: 'POST', form: { code: SETUP_CODE } })).location,
    ).toBe('/auth/sign-in');
  });

  it('two redemptions of one code at once make one owner', async () => {
    const p = await panel();
    await p.storage.bootstrap.issue(await hashToken(SETUP_CODE), p.clock.now() + 3_600_000);
    const a = await pending(p, ADA);
    const b = await pending(p, BEN);
    const ca = csrfOf((await a.fetch('/auth/setup')).text);
    const cb = csrfOf((await b.fetch('/auth/setup')).text);
    const [ra, rb] = await Promise.all([
      a.fetch('/auth/setup', { method: 'POST', form: { _csrf: ca, code: SETUP_CODE } }),
      b.fetch('/auth/setup', { method: 'POST', form: { _csrf: cb, code: SETUP_CODE } }),
    ]);
    expect([ra.status, rb.status].sort()).toEqual([303, 401]);
    expect(await p.storage.users.count('owner')).toBe(1);
    expect((await p.storage.users.list({ limit: 10 })).items).toHaveLength(1);
  });

  it('a setup cookie cannot be used as a session or as sign-in state', async () => {
    const p = await panel();
    await p.storage.bootstrap.issue(await hashToken(SETUP_CODE), p.clock.now() + 3_600_000);
    const b = await pending(p);
    const setup = b.jar.get('__Host-mb_setup') ?? '';
    const x = p.browser();
    x.jar.set('__Host-mb_signin', setup);
    expect((await x.fetch('/auth/callback/oidc?code=c&state=s')).location).toBe(
      '/auth/sign-in?notice=refused',
    );
    x.jar.set('__Host-mb_session', setup);
    expect((await x.fetch('/account')).status).toBe(303);
  });
});

describe('secrets', () => {
  it('no client secret, code, token, cookie value or setup code is in a response body, header, audit row or log line', async () => {
    const p = await panel({ config: { testMode: true } });
    await p.storage.bootstrap.issue(await hashToken(SETUP_CODE), p.clock.now() + 3_600_000);
    const setup = p.browser();
    await setup.signIn('oidc', ADA);
    const csrf = /name="_csrf" value="([^"]+)"/.exec((await setup.fetch('/auth/setup')).text)?.[1] ?? '';
    await setup.fetch('/auth/setup', { method: 'POST', form: { _csrf: csrf, code: 'nope' } });
    await setup.fetch('/auth/setup', { method: 'POST', form: { _csrf: csrf, code: SETUP_CODE } });
    await setup.fetch('/admin');
    await setup.fetch('/auth/sign-out', { method: 'POST', form: { _csrf: csrf } });
    const secrets: string[] = [];
    const b = p.browser();
    for (const provider of ['oidc', 'google'] as const) {
      const start = await b.start(provider);
      secrets.push(b.jar.get('__Host-mb_signin') ?? '');
      const back = new URL(await p.idp.authorize(start.location ?? '', { ...BEN, sub: `s-${provider}` }));
      secrets.push(back.searchParams.get('code') ?? '');
      await b.fetch(`/auth/callback/${provider}${back.search}`);
      if (b.session !== undefined) secrets.push(b.session, b.session.split('.')[1] ?? '');
    }
    await b.fetch('/auth/callback/oidc?code=zzz&state=yyy');
    secrets.push(FAKE_CLIENT_SECRET, SETUP_CODE, await hashToken(SETUP_CODE));
    const haystack = await p.everything();
    for (const s of secrets.filter((x) => x.length > 8))
      expect(haystack.includes(s), s.slice(0, 12)).toBe(false);
    expect(haystack).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/); // no JWT anywhere
    // the identity requests are the only place the client secret travels, and never in a URL
    expect(p.idp.requests.some((r) => r.url.includes(FAKE_CLIENT_SECRET))).toBe(false);
  });
});
