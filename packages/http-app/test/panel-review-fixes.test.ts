// SPDX-License-Identifier: Apache-2.0
// Phase 4 review fixes (P4-09): per-user limits, re-authentication per provider, issuer-bound identities, the form cap on
// bytes read, headers by decoded path, sign-in bookkeeping and the way back to a form after re-authentication.
import { resolveSignIn } from '@mirakl-bridge/auth';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { FAKE_ISSUER, FAKE_TEAM } from '../../auth/test/harness/fake-idp.ts';
import type { AppVariables } from '../src/mcp.ts';
import { createGuards, createPanelKit, defaultPages, USER_REQUESTS_PER_MINUTE } from '../src/panel/index.ts';
import { ADA, type Browser, type Panel, PUBLIC_URL, panel } from './panel-harness.ts';

const MIN = 60_000;
const secs = (p: Panel, agoMs = 0): number => Math.floor((p.clock.now() - agoMs) / 1000);

async function owner(p: Panel, id: 'oidc' | 'google' = 'oidc') {
  const ada = await p.user('ada@example.com', 'owner', 'Ada Owner');
  const b = p.browser();
  await b.signIn(id, ADA);
  return { ada, b };
}

describe('A3: the panel limit and sign-ins are counted per person', () => {
  it('limits a person across sessions, so a new session does not reset the budget', async () => {
    const p = await panel();
    await owner(p);
    const browsers: Browser[] = [];
    for (let i = 0; i < 4; i++) {
      const b = p.browser();
      await b.signIn('oidc', ADA);
      browsers.push(b);
    }
    let served = 0;
    let refused = 0;
    // 100 requests in each of four sessions stays under 120 each but passes 300 in total
    for (let round = 0; round < 100; round++)
      for (const b of browsers) {
        const r = await b.fetch('/account/devices');
        if (r.status === 429) refused++;
        else served++;
      }
    expect(refused).toBeGreaterThan(0);
    expect(served).toBeLessThanOrEqual(USER_REQUESTS_PER_MINUTE);
    p.clock.advance(61_000);
    expect((await browsers[0]?.fetch('/account/devices'))?.status).toBe(200);
  });

  it('throttles successful sign-ins per person like any refusal: counted, one throttled audit row', async () => {
    const p = await panel({ clientAddress: () => '203.0.113.7' });
    const { ada } = await owner(p); // one sign-in
    for (let i = 0; i < 9; i++) expect((await p.browser().signIn('oidc', ADA)).location).toBe('/account');
    const eleventh = p.browser();
    const refused = await eleventh.signIn('oidc', ADA);
    expect(refused.location).toBe('/auth/sign-in?notice=refused');
    expect(eleventh.session).toBeUndefined();
    expect(await p.storage.sessions.countForUser(ada.id)).toBe(10);
    const rows = (await p.storage.audit.list({ limit: 100 })).items.filter(
      (r) => r.action === 'signin.refused',
    );
    expect(rows).toHaveLength(1);
    // the window passes: the person signs in again
    p.clock.advance(11 * MIN);
    expect((await p.browser().signIn('oidc', ADA)).location).toBe('/account');
  });
});

describe('A5: re-authentication per provider', () => {
  const stale = async (p: Panel, b: Browser) => {
    p.clock.advance(11 * MIN);
    return (await b.fetch('/auth/reauth')).status; // 200: the page asks to sign in again
  };

  it.each(['oidc'] as const)(
    '%s: needs a fresh auth_time, otherwise the session stays as it was',
    async (id) => {
      const p = await panel();
      const { b } = await owner(p, id);
      expect(await stale(p, b)).toBe(200);
      const before = b.session;
      // a provider that ignores max_age=0 and sends no auth_time did not re-authenticate
      p.idp.switches.noAuthTime = true;
      const none = await b.signIn(id, ADA, { reauth: true, returnTo: '/admin/users' });
      expect(none.status).toBe(403);
      expect(none.text).toContain('did not say when you signed in');
      expect(b.session).toBe(before);
      expect((await b.fetch('/auth/reauth')).status).toBe(200); // still stale
      p.idp.reset();
      // one that reports an old login
      const old = await b.signIn(id, { ...ADA, authTime: secs(p, 6 * MIN) }, { reauth: true });
      expect(old.location).toMatch(/^\/auth\/reauth/);
      expect(b.session).toBe(before);
      // one in the future beyond the skew
      const future = await b.signIn(id, { ...ADA, authTime: secs(p) + 600 }, { reauth: true });
      expect(future.location).toMatch(/^\/auth\/reauth/);
      // a fresh one succeeds, and the session is recent again
      const ok = await b.signIn(
        id,
        { ...ADA, authTime: secs(p, 4 * MIN) },
        { reauth: true, returnTo: '/admin/users' },
      );
      expect(ok.location).toBe('/admin/users');
      expect(b.session).not.toBe(before);
      expect((await b.fetch('/auth/reauth')).location).toBe('/account');
    },
  );

  it('google: asks for auth_time through claims, refuses a stale one, keeps the round trip without one', async () => {
    const p = await panel();
    const { b } = await owner(p, 'google');
    expect(await stale(p, b)).toBe(200);
    const before = b.session;
    // Google sends auth_time only when the project enabled it: the request asks for it
    const url = new URL((await b.start('google', { reauth: true })).location ?? '');
    expect(JSON.parse(url.searchParams.get('claims') ?? '{}')).toEqual({
      id_token: { auth_time: { essential: true } },
    });
    // a stale auth_time is refused, the session stays as it was
    const old = await b.signIn('google', { ...ADA, authTime: secs(p, 6 * MIN) }, { reauth: true });
    expect(old.location).toMatch(/^\/auth\/reauth/);
    expect(b.session).toBe(before);
    // without auth_time (the default for a Google project) the round trip counts, like GitHub's (documented)
    p.idp.switches.noAuthTime = true;
    const none = await b.signIn('google', ADA, { reauth: true, returnTo: '/admin/users' });
    expect(none.location).toBe('/admin/users');
    expect(b.session).not.toBe(before);
  });

  it('a plain sign-in does not need auth_time, and the forced request carries max_age=0', async () => {
    const p = await panel();
    const b = p.browser();
    await p.user('ada@example.com', 'owner');
    p.idp.switches.noAuthTime = true;
    expect((await b.signIn('oidc', ADA)).location).toBe('/account');
    const url = new URL((await b.start('oidc', { reauth: true })).location ?? '');
    expect([url.searchParams.get('max_age'), url.searchParams.get('prompt')]).toEqual(['0', 'login']);
    const g = new URL((await b.start('google', { reauth: true })).location ?? '');
    expect(g.searchParams.get('max_age')).toBe('0');
  });

  it('GitHub keeps its round trip (it cannot be forced to prompt)', async () => {
    const gh = { ...ADA, githubId: 7 };
    const p2 = await panel();
    await p2.user('ada@example.com', 'owner');
    const b2 = p2.browser();
    await b2.signIn('github', gh);
    p2.clock.advance(11 * MIN);
    expect((await b2.fetch('/auth/reauth')).status).toBe(200);
    expect((await b2.signIn('github', gh, { reauth: true })).location).toBe('/account');
    expect((await b2.fetch('/auth/reauth')).location).toBe('/account');
  });

  it('Cloudflare Access: the login time counts, not the assertion iat (ADR-0039)', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'owner');
    const b = p.browser();
    p.idp.switches.issuedAgo = 3600; // an old application token
    p.idp.switches.accessLoginAgo = 3600;
    const header = { 'cf-access-jwt-assertion': await p.idp.accessAssertion(ADA) };
    expect((await b.fetch('/auth/start/cf-access', { headers: header })).location).toBe('/account');
    expect((await b.fetch('/auth/reauth')).status).toBe(200); // the session is already stale
    p.idp.switches.accessLoginAgo = 0; // a new login at Access
    const again = await b.fetch('/auth/start/cf-access?reauth=1&return=%2Fadmin%2Fusers', {
      headers: header,
    });
    expect(again.location).toBe('/admin/users');
    expect((await b.fetch('/auth/reauth')).location).toBe('/account'); // recent now
    // an assertion that cannot be verified is not a re-authentication
    const forged = await b.fetch('/auth/start/cf-access?reauth=1', {
      headers: { 'cf-access-jwt-assertion': `${header['cf-access-jwt-assertion'].slice(0, -4)}AAAA` },
    });
    expect(forged.location).toBe('/auth/sign-in?notice=refused');
  });
});

describe('A6: the issuer is part of the stored identity', () => {
  it('binds generic OIDC as <issuer>|<sub> and Access as <team>|<sub>; Google and GitHub stay bare', async () => {
    const p = await panel();
    const a = await p.user('ada@example.com', 'member');
    await p.browser().signIn('oidc', ADA);
    expect((await p.storage.identities.byUser(a.id))?.subject).toBe(`${FAKE_ISSUER}|sub-ada`);

    const q = await panel();
    const c = await q.user('ada@example.com', 'member');
    await q.browser().signIn('google', ADA);
    expect((await q.storage.identities.byUser(c.id))?.subject).toBe('sub-ada');

    const r = await panel();
    const d = await r.user('ada@example.com', 'member');
    await r.browser().fetch('/auth/start/cf-access', {
      headers: { 'cf-access-jwt-assertion': await r.idp.accessAssertion(ADA) },
    });
    expect((await r.storage.identities.byUser(d.id))?.subject).toBe(`${FAKE_TEAM}|sub-ada`);
  });

  it('a changed issuer (or team) with a colliding sub does not sign in the bound person', async () => {
    const p = await panel();
    const a = await p.user('ada@example.com', 'member');
    await p.browser().signIn('oidc', ADA);
    const who = (provider: 'oidc' | 'cf-access', subject: string) => ({
      provider,
      subject,
      email: 'ada@example.com',
      emailVerified: true as const,
      displayName: null,
    });
    const at = { now: p.clock.now() };
    const policy = { allowDomains: [] };
    for (const w of [who('oidc', 'https://other.example.test|sub-ada'), who('oidc', 'sub-ada')])
      expect(await resolveSignIn(p.storage, w, policy, at)).toEqual({
        kind: 'refused',
        reason: 'email-has-other-identity',
      });
    expect(await resolveSignIn(p.storage, who('oidc', `${FAKE_ISSUER}|sub-ada`), policy, at)).toMatchObject({
      kind: 'ok',
      user: { id: a.id },
    });
    // a person bound under Access team A is not signed in by team B's assertion with the same sub
    const q = await panel();
    await q.user('ada@example.com', 'member');
    await q.browser().fetch('/auth/start/cf-access', {
      headers: { 'cf-access-jwt-assertion': await q.idp.accessAssertion(ADA) },
    });
    expect(
      await resolveSignIn(q.storage, who('cf-access', 'other-team|sub-ada'), policy, { now: q.clock.now() }),
    ).toMatchObject({ kind: 'refused' });
  });
});

describe('A7: the form cap counts the bytes read', () => {
  const stream = (chunks: string[]): ReadableStream<Uint8Array> => {
    const enc = new TextEncoder();
    return new ReadableStream({
      start(c) {
        for (const x of chunks) c.enqueue(enc.encode(x));
        c.close();
      },
    });
  };
  const csrfOf = async (b: Browser): Promise<string> =>
    /name="_csrf" value="([^"]+)"/.exec((await b.fetch('/account/sessions')).text)?.[1] ?? '';

  it('refuses a chunked body over the cap without Content-Length, and accepts a small chunked one', async () => {
    const p = await panel();
    const { b } = await owner(p);
    const csrf = await csrfOf(b);
    expect(csrf).toHaveLength(43);
    const big = stream([`_csrf=${csrf}&pad=`, 'x'.repeat(40_000), 'x'.repeat(40_000)]);
    const refused = await b.fetch('/account/sessions/end-others', {
      method: 'POST',
      body: big,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      duplex: 'half',
    } as RequestInit);
    expect(refused.status).toBe(413);
    const small = stream([`_csrf=${csrf.slice(0, 20)}`, csrf.slice(20)]);
    const ok = await b.fetch('/account/sessions/end-others', {
      method: 'POST',
      body: small,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      duplex: 'half',
    } as RequestInit);
    expect(ok.status).toBe(303);
  });
});

describe('A8: panel headers follow the decoded path', () => {
  it('gives /%61ccount the panel CSP like /account', async () => {
    const p = await panel();
    const b = p.browser();
    for (const path of ['/account', '/%61ccount', '/%61dmin/users', '/auth/%73ign-in']) {
      const r = (await b.fetch(path)).res;
      expect(r.headers.get('content-security-policy'), path).toContain("default-src 'none'");
      expect(r.headers.get('cache-control'), path).toBe('no-store');
    }
  });
});

describe('sign-in bookkeeping', () => {
  it('records the last sign-in on the identity, and writes sign-in and sign-out as auth rows', async () => {
    const p = await panel();
    const { ada, b } = await owner(p);
    const first = await p.storage.identities.byUser(ada.id);
    expect(first?.lastSignInAt).toBe(p.clock.now());
    p.clock.advance(5 * MIN);
    await p.browser().signIn('oidc', { ...ADA, email: 'Ada@Example.com' });
    expect((await p.storage.identities.byUser(ada.id))?.lastSignInAt).toBe(p.clock.now());
    const csrf = /name="_csrf" value="([^"]+)"/.exec((await b.fetch('/account')).text)?.[1] ?? '';
    await b.fetch('/auth/sign-out', { method: 'POST', form: { _csrf: csrf } });
    const rows = (await p.storage.audit.list({ limit: 50 })).items;
    for (const action of ['signin.ok', 'signout'])
      expect(rows.filter((r) => r.action === action).map((r) => r.kind)).not.toContain('admin');
    expect(rows.filter((r) => r.action === 'signout').map((r) => r.kind)).toEqual(['auth']);
    expect(rows.filter((r) => r.action === 'signin.ok').every((r) => r.kind === 'auth')).toBe(true);
  });
});

describe('reauthRedirect: the way back to a form', () => {
  function app(p: Panel) {
    const kit = createPanelKit(p.deps, true, defaultPages);
    const g = createGuards(kit);
    const a = new Hono<{ Variables: AppVariables }>();
    for (const path of [
      '/admin/users/usr_aaaaaaaaaaaaaaaaaaaaaaaaaa/role',
      '/admin/users/usr_aaaaaaaaaaaaaaaaaaaaaaaaaa',
      '/admin/users',
      '/account/keys/delete',
    ])
      a.post(path, g.requireSession, g.requireCsrf, g.requireRecentAuth, (c) => c.text('did it'));
    return a;
  }

  it('sends a POST back to the form it came from, or to the resource page, never off the panel', async () => {
    const p = await panel();
    const { b } = await owner(p);
    p.clock.advance(11 * MIN);
    const a = app(p);
    const csrf = await (async () => {
      // a fresh session cannot render a page now (stale pages still render): read the token from /account
      const t = /name="_csrf" value="([^"]+)"/.exec((await b.fetch('/account')).text)?.[1];
      return t ?? '';
    })();
    const post = async (path: string, referer?: string) => {
      const r = await a.request(`${PUBLIC_URL}${path}`, {
        method: 'POST',
        headers: {
          cookie: `__Host-mb_session=${b.session}`,
          'x-csrf-token': csrf,
          ...(referer === undefined ? {} : { referer }),
        },
      });
      return r.headers.get('location');
    };
    const id = 'usr_aaaaaaaaaaaaaaaaaaaaaaaaaa';
    const enc = encodeURIComponent;
    // no Referer: the resource page (a trailing action segment dropped)
    expect(await post(`/admin/users/${id}/role`)).toBe(`/auth/reauth?return=${enc(`/admin/users/${id}`)}`);
    expect(await post(`/admin/users/${id}`)).toBe(`/auth/reauth?return=${enc(`/admin/users/${id}`)}`);
    expect(await post('/admin/users')).toBe(`/auth/reauth?return=${enc('/admin/users')}`);
    expect(await post('/account/keys/delete')).toBe(`/auth/reauth?return=${enc('/account/keys')}`);
    // a same-origin panel Referer wins, query included
    expect(await post(`/admin/users/${id}/role`, `${PUBLIC_URL}/admin/users/new?x=1`)).toBe(
      `/auth/reauth?return=${enc('/admin/users/new?x=1')}`,
    );
    // another origin, a non-panel path or the admin API are ignored
    for (const bad of [
      'https://evil.example.test/admin/users/new',
      `${PUBLIC_URL}/admin/api/v1/users`,
      'nonsense',
    ])
      expect(await post(`/admin/users/${id}/role`, bad)).toBe(
        `/auth/reauth?return=${enc(`/admin/users/${id}`)}`,
      );
  });
});
