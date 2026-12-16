// SPDX-License-Identifier: Apache-2.0
// The guards other screens compose (`requireSession`, `requireRole`, `requireCsrf`, `requireRecentAuth`), CSRF on
// sign-out, re-authentication, and the injected pages.
import { StorageError } from '@mirakl-bridge/storage';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { AppVariables } from '../src/mcp.ts';
import {
  type AuthPages,
  createGuards,
  createPanelKit,
  defaultPages,
  safeReturn,
} from '../src/panel/index.ts';
import { ADA, BEN, type Panel, PUBLIC_URL, panel } from './panel-harness.ts';

const MIN = 60_000;

/** The panel's guards on test routes under /admin, sharing the harness's storage and clock. */
function screens(p: Panel) {
  const kit = createPanelKit(p.deps, true, defaultPages);
  const g = createGuards(kit);
  const app = new Hono<{ Variables: AppVariables }>();
  app.get('/admin/x', g.requireSession, g.requireRole('admin'), (c) =>
    c.text(`hello ${c.get('session').name} ${c.get('session').role}`),
  );
  app.get('/admin/owner-only', g.requireSession, g.requireRole('owner'), (c) => c.text('owner'));
  app.post('/admin/x', g.requireSession, g.requireRole('admin'), g.requireCsrf, g.requireRecentAuth, (c) =>
    c.text('did it'),
  );
  app.get('/admin/sensitive', g.requireSession, g.requireRecentAuth, (c) => c.text('sensitive'));
  return (path: string, cookie: string | undefined, init: RequestInit = {}) =>
    app.request(`${PUBLIC_URL}${path}`, {
      ...init,
      headers: {
        ...(cookie === undefined ? {} : { cookie: `__Host-mb_session=${cookie}` }),
        ...(init.headers as object),
      },
    });
}

const csrfFrom = async (b: ReturnType<Panel['browser']>): Promise<string> =>
  /name="_csrf" value="([^"]+)"/.exec((await b.fetch('/account')).text)?.[1] ?? '';

describe('sign-out', () => {
  it('needs this session’s token, ends the session, clears the cookie and says so', async () => {
    const p = await panel();
    const ada = await p.user('ada@example.com', 'owner');
    const b = p.browser();
    await b.signIn('oidc', ADA);
    const other = p.browser();
    await other.signIn('oidc', ADA);
    const csrf = await csrfFrom(b);
    const theirs = await csrfFrom(other);
    expect(csrf).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(csrf).not.toBe(theirs);
    for (const form of [{}, { _csrf: '' }, { _csrf: 'x'.repeat(43) }, { _csrf: theirs }]) {
      const r = await b.fetch('/auth/sign-out', { method: 'POST', form });
      expect(r.status, JSON.stringify(form)).toBe(403);
    }
    expect((await b.fetch('/account')).status).toBe(200); // still signed in
    const ok = await b.fetch('/auth/sign-out', { method: 'POST', form: { _csrf: csrf } });
    expect([ok.status, ok.location]).toEqual([303, '/auth/sign-in?notice=signed-out']);
    expect(b.jar.has('__Host-mb_session')).toBe(false);
    expect(await p.storage.sessions.countForUser(ada.id)).toBe(1);
    expect((await other.fetch('/account')).status).toBe(200);
    const audit = (await p.storage.audit.list({ limit: 50 })).items.find((r) => r.action === 'signout');
    expect(audit).toMatchObject({ userId: ada.id, outcome: 'ok' });
    expect((await b.fetch('/auth/sign-in?notice=signed-out')).text).toContain('signed out');
  });

  it('accepts the token as a header, and is harmless without a session', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'owner');
    const b = p.browser();
    await b.signIn('oidc', ADA);
    const csrf = await csrfFrom(b);
    expect(
      (await b.fetch('/auth/sign-out', { method: 'POST', headers: { 'x-csrf-token': csrf } })).status,
    ).toBe(303);
    expect((await p.browser().fetch('/auth/sign-out', { method: 'POST' })).location).toBe('/auth/sign-in');
  });

  it('is refused from another origin, and is not a GET', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'owner');
    const b = p.browser();
    await b.signIn('oidc', ADA);
    const csrf = await csrfFrom(b);
    const r = await b.fetch('/auth/sign-out', {
      method: 'POST',
      form: { _csrf: csrf },
      headers: { origin: 'https://evil.example.test' },
    });
    expect(r.status).toBe(403);
    expect((await b.fetch('/account')).status).toBe(200);
    expect((await b.fetch('/auth/sign-out')).status).toBe(404);
  });
});

describe('the guards', () => {
  it('requireSession gives the handler the signed-in person with a fresh role', async () => {
    const p = await panel();
    const ada = await p.user('ada@example.com', 'admin', 'Ada Admin');
    await p.user('root@example.com', 'owner');
    const b = p.browser();
    await b.signIn('oidc', ADA);
    const call = screens(p);
    const ok = await call('/admin/x', b.session);
    expect([ok.status, await ok.text()]).toEqual([200, 'hello Ada Admin admin']);
    await p.storage.users.update(ada.id, { name: 'Ada B', role: 'admin' });
    expect(await (await call('/admin/x', b.session)).text()).toBe('hello Ada B admin');
    const none = await call('/admin/x', undefined);
    expect([none.status, none.headers.get('location')]).toEqual([303, '/auth/sign-in?return=%2Fadmin%2Fx']);
    const garbage = await call('/admin/x', 'not-a-session');
    expect(garbage.status).toBe(303);
    expect(garbage.headers.get('set-cookie')).toMatch(/__Host-mb_session=; .*Max-Age=0/);
    expect((await call('/admin/x', undefined, { method: 'POST' })).status).toBe(401);
  });

  it('requireRole: admin lets admins and owners in, owner only owners', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'admin');
    await p.user('ben@example.com', 'owner');
    await p.user('cy@example.com', 'member');
    const call = screens(p);
    const sessions: Record<string, string> = {};
    for (const [k, person] of [
      ['admin', ADA],
      ['owner', BEN],
      ['member', { sub: 'sub-cy', email: 'cy@example.com' }],
    ] as const) {
      const b = p.browser();
      await b.signIn('oidc', person);
      sessions[k] = b.session as string;
    }
    const status = async (path: string, who: string) => (await call(path, sessions[who])).status;
    expect([
      await status('/admin/x', 'admin'),
      await status('/admin/x', 'owner'),
      await status('/admin/x', 'member'),
    ]).toEqual([200, 200, 403]);
    expect([await status('/admin/owner-only', 'admin'), await status('/admin/owner-only', 'owner')]).toEqual([
      403, 200,
    ]);
  });

  it('requireCsrf refuses a missing, wrong and another session’s token, and accepts its own', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'owner');
    const a = p.browser();
    const b = p.browser();
    await a.signIn('oidc', ADA);
    await b.signIn('oidc', ADA);
    const call = screens(p);
    const mine = await csrfFrom(a);
    const theirs = await csrfFrom(b);
    const post = (token: string | undefined, how: 'header' | 'form' = 'header') =>
      call('/admin/x', a.session, {
        method: 'POST',
        ...(how === 'header'
          ? { headers: token === undefined ? {} : { 'x-csrf-token': token } }
          : {
              headers: { 'content-type': 'application/x-www-form-urlencoded' },
              body: token === undefined ? '' : `_csrf=${token}`,
            }),
      });
    expect((await post(undefined)).status).toBe(403);
    expect((await post('x'.repeat(43))).status).toBe(403);
    expect((await post(theirs)).status).toBe(403);
    expect((await post(theirs, 'form')).status).toBe(403);
    expect((await post(mine)).status).toBe(200);
    expect(await (await post(mine, 'form')).text()).toBe('did it');
    // a GET never needs one
    expect((await call('/admin/x', a.session)).status).toBe(200);
  });

  it('requireRecentAuth sends a stale sign-in through /auth/reauth with a same-origin way back', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'owner');
    const b = p.browser();
    await b.signIn('oidc', ADA);
    const call = screens(p);
    expect((await call('/admin/sensitive', b.session)).status).toBe(200);
    p.clock.advance(9 * MIN + 59_000);
    expect((await call('/admin/sensitive', b.session)).status).toBe(200);
    p.clock.advance(2000);
    const stale = await call('/admin/sensitive?tab=keys', b.session);
    expect([stale.status, stale.headers.get('location')]).toEqual([
      303,
      '/auth/reauth?return=%2Fadmin%2Fsensitive%3Ftab%3Dkeys',
    ]);
    const csrf = await csrfFrom(b);
    const post = await call('/admin/x', b.session, { method: 'POST', headers: { 'x-csrf-token': csrf } });
    // a POST goes back to its form's page (no Referer here: the resource path)
    expect([post.status, post.headers.get('location')]).toEqual([303, '/auth/reauth?return=%2Fadmin%2Fx']);

    // /auth/reauth offers the providers with reauth=1 and the way back; a new sign-in makes it recent again
    const page = await b.fetch('/auth/reauth?return=%2Fadmin%2Fsensitive');
    expect(page.status).toBe(200);
    expect(page.text).toContain('/auth/start/oidc?reauth=1&amp;return=%2Fadmin%2Fsensitive');
    const back = await b.signIn('oidc', ADA, { reauth: true, returnTo: '/admin/sensitive' });
    expect(back.location).toBe('/admin/sensitive');
    expect((await call('/admin/sensitive', b.session)).status).toBe(200);
    expect((await b.fetch('/auth/reauth')).location).toBe('/account'); // already recent
  });

  it('a re-authentication that the provider says is old stays stale', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'owner');
    const b = p.browser();
    const old = Math.floor(p.clock.now() / 1000) - 3600;
    await b.signIn('oidc', { ...ADA, authTime: old });
    const call = screens(p);
    expect((await call('/admin/sensitive', b.session)).status).toBe(303);
  });

  it('never redirects off the panel, whatever is asked', async () => {
    const p = await panel();
    await p.user('ada@example.com', 'owner');
    const b = p.browser();
    await b.signIn('oidc', ADA);
    p.clock.advance(11 * MIN);
    for (const ret of [
      '//evil.example.test',
      'https://evil.example.test',
      '/\\evil.example.test',
      'javascript:1',
      '/admin/api/v1/users',
    ]) {
      const r = await b.fetch(`/auth/reauth?return=${encodeURIComponent(ret)}`);
      expect(r.text).not.toContain('evil.example.test');
      expect(r.text).not.toContain('/admin/api');
      const s = await b.fetch(`/auth/sign-in?return=${encodeURIComponent(ret)}`);
      expect(s.status === 303 ? s.location : s.text).not.toMatch(/evil\.example\.test|\/admin\/api/);
    }
    expect(safeReturn('/admin/users?a=1#frag')).toBe('/admin/users?a=1');
    expect(safeReturn(undefined)).toBe('/account');
    expect(safeReturn('/x'.repeat(200))).toBe('/account');
  });
});

describe('injected pages', () => {
  it('uses the renderer the host gives, and escapes nothing itself', async () => {
    const calls: string[] = [];
    const pages: AuthPages = {
      signIn: (a) => (
        calls.push('signIn'),
        `<html>signin ${a.providers.map((x) => x.id).join(',')} ${a.notice ?? ''}</html>`
      ),
      setup: (a) => (
        calls.push('setup'), `<html>setup ${a.email} ${a.csrf.length} ${a.refused === true}</html>`
      ),
      error: (a) => (calls.push('error'), `<html>error ${a.status} ${a.title}</html>`),
      home: (a) => (
        calls.push('home'), `<html>home ${a.area} ${a.user.name} ${a.user.role} ${a.csrf.length}</html>`
      ),
    };
    const p = await panel({ pages });
    await p.user('ada@example.com', 'owner', 'Ada');
    const b = p.browser();
    expect((await b.fetch('/auth/sign-in')).text).toBe('<html>signin google,github,oidc,cf-access </html>');
    await b.signIn('oidc', ADA);
    expect((await b.fetch('/admin')).text).toBe('<html>home admin Ada owner 43</html>');
    expect((await b.fetch('/auth/start/nope')).text).toContain('error 404');
    expect(new Set(calls)).toEqual(new Set(['signIn', 'home', 'error']));
    // injected pages still get the panel's headers
    expect((await b.fetch('/admin')).res.headers.get('content-security-policy')).toContain(
      "script-src 'self'",
    );
  });
});

describe('storage guarantees the panel relies on', () => {
  it('the last owner cannot be demoted or disabled, with or without sessions', async () => {
    const p = await panel();
    const ada = await p.user('ada@example.com', 'owner');
    await p.browser().signIn('oidc', ADA);
    await expect(
      p.storage.users.update(ada.id, { role: 'admin' }, { keepOneOwner: true }),
    ).rejects.toBeInstanceOf(StorageError);
    await expect(
      p.storage.users.update(ada.id, { disabledAt: 1 }, { keepOneOwner: true }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(await p.storage.sessions.countForUser(ada.id)).toBe(1); // the refused change ended nothing
  });
});
