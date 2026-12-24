// SPDX-License-Identifier: Apache-2.0
// Ending every session (ADR-0039): the panel action, the admin API route, and sign-out on the pages a signed-in person
// can land on (the consent page and error pages).
import { hashToken, newToken } from '@mirakl-bridge/auth';
import { describe, expect, it } from 'vitest';
import { cimdClient } from './oauth-fixtures.ts';
import { ADA, BEN, type Browser, type Panel, panel } from './panel-harness.ts';

const MIN = 60_000;
const PATH = '/admin/users/end-all-sessions';

const csrfOf = async (b: Browser): Promise<string> =>
  /name="_csrf" value="([^"]+)"/.exec((await b.fetch('/account')).text)?.[1] ?? '';
const post = (b: Browser, csrf: string, form: Record<string, string> = { confirm: 'yes' }) =>
  b.fetch(PATH, { method: 'POST', form: { _csrf: csrf, ...form } });
const live = async (b: Browser): Promise<boolean> => (await b.fetch('/account')).status === 200;
const rows = async (p: Panel) =>
  (await p.storage.audit.list({ limit: 100 })).items.filter((r) => r.action === 'session.revoke-all');

async function world() {
  const p = await panel();
  const ada = await p.user('ada@example.com', 'owner', 'Ada Harbor');
  const ben = await p.user('ben@example.com', 'admin', 'Ben Quay');
  const a = p.browser();
  const b = p.browser();
  await a.signIn('oidc', ADA);
  await b.signIn('oidc', BEN);
  return { p, ada, ben, a, b };
}

describe('panel: end every session', () => {
  it('ends all of them, the acting owner included, with an audit row, and says so', async () => {
    const { p, ada, a, b } = await world();
    expect((await a.fetch('/admin/users')).text).toContain(`action="${PATH}"`);
    const res = await post(a, await csrfOf(a));
    expect(res.location).toBe('/auth/sign-in?notice=all-ended');
    expect(a.session).toBeUndefined();
    expect((await a.fetch(res.location ?? '')).text).toContain('Every session on this server was ended');
    expect(await live(a)).toBe(false);
    expect(await live(b)).toBe(false);
    expect(await rows(p)).toMatchObject([{ userId: ada.id, outcome: 'ok', kind: 'admin' }]);
    // signing in again works
    await b.signIn('oidc', BEN);
    expect(await live(b)).toBe(true);
  });

  it('is refused to an admin, without the CSRF token, unconfirmed or with an old sign-in', async () => {
    const { p, a, b } = await world();
    expect((await b.fetch('/admin/users')).text).not.toContain(PATH);
    expect((await post(b, await csrfOf(b))).status).toBe(403);
    expect((await post(a, 'x'.repeat(43))).status).toBe(403);
    expect((await post(a, await csrfOf(a), {})).location).toContain('flash=confirm_needed');
    const csrf = await csrfOf(a);
    p.clock.advance(11 * MIN);
    expect((await post(a, csrf)).location).toContain('/auth/reauth');
    expect(await live(a)).toBe(true);
    expect(await live(b)).toBe(true);
    expect(await rows(p)).toEqual([]);
  });
});

describe('admin API: POST /sessions/end-all', () => {
  const call = async (p: Panel, userId: string) => {
    const token = newToken('admin');
    await p.storage.tokens.create(
      {
        kind: 'admin',
        userId,
        name: 'ops',
        hash: await hashToken(token),
        expiresAt: p.clock.now() + 60_000,
      },
      p.clock.now(),
    );
    return p.request('/admin/api/v1/sessions/end-all', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    });
  };

  it('is owner only, ends every session and counts them', async () => {
    const { p, ada, ben, a, b } = await world();
    const refused = await call(p, ben.id);
    expect(refused.status).toBe(403);
    expect(await live(a)).toBe(true);
    const res = await call(p, ada.id);
    expect([res.status, await res.json()]).toEqual([200, { ended: 2 }]);
    expect(await live(a)).toBe(false);
    expect(await live(b)).toBe(false);
    expect((await rows(p)).map((r) => r.outcome).sort()).toEqual(['ok', 'refused']);
  });
});

describe('sign-out is on every page a signed-in person sees', () => {
  const signOut = 'action="/auth/sign-out"';

  it('error pages of the panel', async () => {
    const { a, b } = await world();
    const missing = await a.fetch('/admin/users/usr_nope');
    expect([missing.status, missing.text.includes(signOut)]).toEqual([404, true]);
    const forged = await b.fetch(PATH, { method: 'POST', form: { _csrf: 'no' } });
    expect([forged.status, forged.text.includes(signOut)]).toEqual([403, true]);
  });

  it('the consent page shows the person and a sign-out button that works', async () => {
    const p = await panel({ config: { oauth: { enabled: true, clientHosts: [] } } });
    const ada = await p.user('ada@example.com', 'owner', 'Ada Harbor');
    const { workspace } = await p.seed({ slug: 'east' });
    await p.storage.grants.create(
      { workspaceId: workspace.id, userId: ada.id, groups: ['core'], customerData: false, accounting: false },
      p.clock.now(),
    );
    const client = await cimdClient(p.storage, p.clock.now());
    const b = p.browser();
    await b.signIn('oidc', ADA);
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: client.clientId,
      redirect_uri: client.redirectUris[0] ?? '',
      code_challenge: 'A'.repeat(43),
      code_challenge_method: 'S256',
      resource: `https://mcp.example.test/w/${workspace.slug}/mcp`,
      state: 's1',
    });
    const page = await b.fetch(`/oauth/authorize?${query}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Ada Harbor');
    expect(page.text).toContain(signOut);
    expect(page.res.headers.get('content-security-policy')).toContain("form-action 'self' ");
    // the button needs the session's token like every other form
    expect((await b.fetch('/auth/sign-out', { method: 'POST', form: {} })).status).toBe(403);
    const csrf = /name="_csrf" value="([^"]+)"/.exec(page.text)?.[1] ?? '';
    // the button carries the authorize URL, so that the right person comes back to this request
    const back = `/oauth/authorize?${query}`;
    const carried = /name="return" value="([^"]+)"/.exec(page.text)?.[1]?.replaceAll('&amp;', '&') ?? '';
    expect(new URL(carried, 'https://x.test').searchParams.toString()).toBe(query.toString());
    const out = await b.fetch('/auth/sign-out', { method: 'POST', form: { _csrf: csrf, return: carried } });
    const to = new URL(out.location ?? '', 'https://x.test');
    expect([to.pathname, to.searchParams.get('notice')]).toEqual(['/auth/sign-in', 'signed-out']);
    expect(to.searchParams.get('return')).toBe(carried);
    expect(b.session).toBeUndefined();
    const signedIn = await b.signIn('oidc', ADA, { returnTo: to.searchParams.get('return') ?? '' });
    expect(signedIn.location).toBe(carried);
    expect((await b.fetch(back)).text).toContain('Allow an app');
    // a return address outside the panel is dropped
    const evil = await b.fetch('/auth/sign-out', {
      method: 'POST',
      form: {
        _csrf: /name="_csrf" value="([^"]+)"/.exec((await b.fetch(back)).text)?.[1] ?? '',
        return: 'https://evil.example.test/',
      },
    });
    expect(evil.location).toBe('/auth/sign-in?notice=signed-out');
  });
});
