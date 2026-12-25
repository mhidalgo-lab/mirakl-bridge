// SPDX-License-Identifier: Apache-2.0
// The people screens (P4-04): users, identity, sessions and tokens, through the real app and the fake identity
// provider. They also prove the owner boundaries of P4-02: only owners create, promote, demote, disable, erase or unbind
// admins and owners; admins manage members only; the last enabled owner stays; nobody changes their own role.
import { hashToken, newToken } from '@mirakl-bridge/auth';
import type { AuditRecord, UserRecord } from '@mirakl-bridge/storage';
import { describe, expect, it } from 'vitest';
import { ADA, BEN, type Browser, type FakePerson, type Panel, panel } from './panel-harness.ts';

const CAL: FakePerson = { sub: 'sub-cal', email: 'cal@example.com', name: 'Cal Pier' };
const DEE: FakePerson = { sub: 'sub-dee', email: 'dee@example.com', name: 'Dee Dock' };
const MIN = 60_000;
const HOSTILE = '<script>alert(1)</script>';

const csrfOf = async (b: Browser): Promise<string> =>
  /name="_csrf" value="([^"]+)"/.exec((await b.fetch('/account')).text)?.[1] ?? '';

interface World {
  p: Panel;
  ada: UserRecord;
  ben: UserRecord;
  cal: UserRecord;
  a: Browser;
  b: Browser;
  c: Browser;
  csrf: { a: string; b: string; c: string };
}

/** Ada (owner), Ben (admin) and Cal (member), all signed in. */
async function world(): Promise<World> {
  const p = await panel();
  const ada = await p.user('ada@example.com', 'owner', 'Ada Harbor');
  const ben = await p.user('ben@example.com', 'admin', 'Ben Quay');
  const cal = await p.user('cal@example.com', 'member', 'Cal Pier');
  const [a, b, c] = [p.browser(), p.browser(), p.browser()] as [Browser, Browser, Browser];
  await a.signIn('oidc', ADA);
  await b.signIn('oidc', BEN);
  await c.signIn('oidc', CAL);
  return { p, ada, ben, cal, a, b, c, csrf: { a: await csrfOf(a), b: await csrfOf(b), c: await csrfOf(c) } };
}

const post = (b: Browser, path: string, csrf: string, form: Record<string, string> = {}) =>
  b.fetch(path, { method: 'POST', form: { _csrf: csrf, ...form } });

const audit = async (p: Panel, action: string): Promise<AuditRecord[]> =>
  (await p.storage.audit.list({ limit: 100 })).items.filter((r) => r.action === action);

const flashOf = (location: string | null): string | null =>
  new URL(location ?? '/', 'https://x.test').searchParams.get('flash');

describe('access', () => {
  it('shows people screens to admins and owners, refuses members, sends the signed-out to sign-in', async () => {
    const w = await world();
    for (const path of [
      '/admin/users',
      '/admin/users/new',
      `/admin/users/${w.cal.id}`,
      '/admin/tokens',
      '/admin/tokens/new',
    ]) {
      expect((await w.a.fetch(path)).status, path).toBe(200);
      expect((await w.b.fetch(path)).status, path).toBe(200);
      expect((await w.c.fetch(path)).status, path).toBe(403);
      expect((await w.p.browser().fetch(path)).status, path).toBe(303);
    }
    for (const path of [
      '/admin/users',
      `/admin/users/${w.cal.id}/role`,
      `/admin/users/${w.cal.id}/disable`,
      `/admin/users/${w.cal.id}/enable`,
      `/admin/users/${w.cal.id}/erase`,
      `/admin/users/${w.cal.id}/unbind`,
      `/admin/users/${w.cal.id}/sessions`,
      '/admin/tokens',
    ]) {
      const r = await post(w.c, path, w.csrf.c, { role: 'owner', confirm: 'yes' });
      expect(r.status, path).toBe(403);
    }
    expect((await w.p.storage.users.get(w.cal.id))?.role).toBe('member');
  });

  it('refuses a POST without this session’s CSRF token and changes nothing', async () => {
    const w = await world();
    const target = `/admin/users/${w.cal.id}/disable`;
    for (const form of [
      { confirm: 'yes' },
      { confirm: 'yes', _csrf: 'x'.repeat(43) },
      { confirm: 'yes', _csrf: w.csrf.a },
    ]) {
      const r = await w.b.fetch(target, { method: 'POST', form });
      expect(r.status).toBe(403);
    }
    expect((await w.p.storage.users.get(w.cal.id))?.disabledAt).toBeUndefined();
    expect(await w.p.storage.sessions.countForUser(w.cal.id)).toBe(1);
  });
});

describe('the user list', () => {
  it('pages by keyset, filters by role and status, and searches by email prefix in email order', async () => {
    const w = await world();
    for (let i = 0; i < 30; i++)
      await w.p.user(`m${String(i).padStart(2, '0')}@example.com`, 'member', `Member ${i}`);
    await w.p.storage.users.update((await w.p.storage.users.byEmail('m05@example.com'))?.id ?? '', {
      disabledAt: w.p.clock.now(),
    });
    const first = await w.b.fetch('/admin/users');
    const next = /href="(\/admin\/users\?after=[^"]+)"/.exec(first.text)?.[1]?.replaceAll('&amp;', '&');
    expect(next).toBeDefined();
    const second = await w.b.fetch(next ?? '');
    expect(second.status).toBe(200);
    expect(second.text).not.toMatch(/href="\/admin\/users\?after=/); // last page: no next link
    // every user on exactly one page
    const emails = (t: string): string[] =>
      [...t.matchAll(/<td>([^<]+@[^<]+)<\/td>/g)].map((m) => m[1] ?? '');
    expect(new Set([...emails(first.text), ...emails(second.text)]).size).toBe(33);

    const search = await w.b.fetch('/admin/users?q=M0');
    expect(emails(search.text)).toEqual([
      'm00@example.com',
      'm01@example.com',
      'm02@example.com',
      'm03@example.com',
      'm04@example.com',
      'm05@example.com',
      'm06@example.com',
      'm07@example.com',
      'm08@example.com',
      'm09@example.com',
    ]);
    expect((await w.b.fetch('/admin/users?q=m1&role=member&status=enabled')).text).toContain(
      'm19@example.com',
    );
    const disabled = await w.b.fetch('/admin/users?status=disabled');
    expect(emails(disabled.text)).toEqual(['m05@example.com']);
    expect(emails((await w.b.fetch('/admin/users?role=owner')).text)).toEqual(['ada@example.com']);
    expect((await w.b.fetch('/admin/users?q=zzz')).text).toContain('No one matches this filter.');
    // a bad filter or cursor is refused with the fixed sentence, never echoed
    const bad = await w.b.fetch(
      `/admin/users?q=${encodeURIComponent(`${HOSTILE}${'x'.repeat(80)}`)}&role=root`,
    );
    expect(bad.status).toBe(200);
    expect(bad.text).not.toContain(HOSTILE);
    expect(bad.text).toContain('not valid');
    const cursor = await w.b.fetch('/admin/users?after=not-a-cursor');
    expect([cursor.status, flashOf(cursor.location)]).toEqual([303, 'invalid']);
  });

  it('escapes hostile names', async () => {
    const w = await world();
    const u = await w.p.user('evil@example.com', 'member', HOSTILE);
    for (const path of ['/admin/users', `/admin/users/${u.id}`]) {
      const t = (await w.b.fetch(path)).text;
      expect(t, path).not.toContain(HOSTILE);
      expect(t, path).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    }
  });
});

describe('the user page', () => {
  it('shows the identity (provider and email, never the subject), live sessions, grants and token counts', async () => {
    const w = await world();
    const s = await w.p.seed({ slug: 'harbor-east' });
    await w.p.storage.grants.create(
      {
        workspaceId: s.workspace.id,
        userId: w.cal.id,
        groups: ['orders'],
        customerData: false,
        accounting: false,
      },
      w.p.clock.now(),
    );
    const page = await w.b.fetch(`/admin/users/${w.cal.id}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('oidc, cal@example.com');
    expect(page.text).not.toContain('sub-cal');
    expect(page.text).toContain('Live sessions (1)');
    expect(page.text).toContain(`href="/admin/workspaces/${s.workspace.id}"`);
    expect(page.text).toContain('harbor-east');
    expect(page.text).toContain('0 live device, 0 live admin');
    const never = await w.b.fetch(`/admin/users/${(await w.p.user('dee@example.com')).id}`);
    expect(never.text).toContain('Not signed in yet');
    expect(never.text).toContain('No live sessions.');
    // sessions of a person whose idle limit passed are not listed as live
    w.p.clock.advance(31 * MIN);
    expect((await w.a.fetch(`/admin/users/${w.cal.id}`)).status).toBe(303); // Ada's own session is idle too
    expect((await w.p.browser().fetch('/admin/users/usr_aaaaaaaaaaaaaaaaaaaaaaaaaa')).status).toBe(303);
  });

  it('answers 404 for an unknown or malformed id', async () => {
    const w = await world();
    expect((await w.b.fetch('/admin/users/usr_aaaaaaaaaaaaaaaaaaaaaaaaaa')).status).toBe(404);
    expect((await w.b.fetch('/admin/users/nope')).status).toBe(404);
    expect((await w.b.fetch('/admin/tokens/tkn_aaaaaaaaaaaaaaaaaaaaaaaaaa')).status).toBe(404);
  });

  it('offers each person only what they may do', async () => {
    const w = await world();
    const ownerSees = (await w.a.fetch(`/admin/users/${w.ben.id}`)).text;
    for (const f of ['/role', '/disable', '/erase', '/unbind', '/sessions'])
      expect(ownerSees).toContain(`${w.ben.id}${f}`);
    const adminOnMember = (await w.b.fetch(`/admin/users/${w.cal.id}`)).text;
    for (const f of ['/disable', '/unbind', '/sessions']) expect(adminOnMember).toContain(`${w.cal.id}${f}`);
    for (const f of ['/role', '/erase']) expect(adminOnMember).not.toContain(`${w.cal.id}${f}`);
    const adminOnOwner = (await w.b.fetch(`/admin/users/${w.ada.id}`)).text;
    for (const f of ['/role', '/disable', '/erase', '/unbind', '/sessions'])
      expect(adminOnOwner).not.toContain(`${w.ada.id}${f}`);
    const self = (await w.a.fetch(`/admin/users/${w.ada.id}`)).text;
    expect(self).toContain('You cannot change your own role');
    expect(self).not.toContain(`${w.ada.id}/role`);
  });
});

describe('creating people', () => {
  it('lets an admin add a member who is then bound by verified email on first sign-in', async () => {
    const w = await world();
    const r = await post(w.b, '/admin/users', w.csrf.b, {
      name: 'Dee Dock',
      email: 'Dee@Example.com',
      role: 'member',
    });
    expect(r.status).toBe(303);
    const dee = await w.p.storage.users.byEmail('dee@example.com');
    expect(dee).toMatchObject({ name: 'Dee Dock', role: 'member' });
    expect(r.location).toBe(`/admin/users/${dee?.id}?flash=created`);
    expect((await audit(w.p, 'user.create'))[0]).toMatchObject({ outcome: 'ok', userId: w.ben.id });
    expect(await w.p.storage.identities.byUser(dee?.id ?? '')).toBeUndefined();
    expect((await w.p.browser().signIn('oidc', DEE)).status).toBe(303);
    expect((await w.p.storage.identities.byUser(dee?.id ?? ''))?.email).toBe('dee@example.com');
  });

  it('refuses an admin who creates an admin or an owner, with a refused audit row and no user', async () => {
    const w = await world();
    for (const role of ['admin', 'owner']) {
      const r = await post(w.b, '/admin/users', w.csrf.b, {
        name: 'Eli',
        email: `eli-${role}@example.com`,
        role,
      });
      expect(r.status).toBe(303); // a privileged role is sensitive: fresh sign-in, so this passes the guard
      expect(flashOf(r.location)).toBe('not_allowed');
      expect(await w.p.storage.users.byEmail(`eli-${role}@example.com`)).toBeUndefined();
    }
    const rows = await audit(w.p, 'user.create');
    expect(rows.filter((x) => x.outcome === 'refused')).toHaveLength(2);
    expect(rows.every((x) => x.userId === w.ben.id)).toBe(true);
  });

  it('lets an owner create an admin, asks for a fresh sign-in first, and shows only member to admins', async () => {
    const w = await world();
    expect((await w.b.fetch('/admin/users/new')).text).not.toContain('value="owner"');
    expect((await w.a.fetch('/admin/users/new')).text).toContain('value="owner"');
    w.p.clock.advance(11 * MIN);
    const stale = await post(w.a, '/admin/users', w.csrf.a, {
      name: 'Fay',
      email: 'fay@example.com',
      role: 'admin',
    });
    expect(stale.status).toBe(303);
    // back to the form's page after signing in again (reauthRedirect)
    expect(stale.location).toMatch(/^\/auth\/reauth\?return=%2Fadmin%2F/);
    expect(await w.p.storage.users.byEmail('fay@example.com')).toBeUndefined();
    await w.a.signIn('oidc', ADA, { reauth: true });
    const ok = await post(w.a, '/admin/users', await csrfOf(w.a), {
      name: 'Fay',
      email: 'fay@example.com',
      role: 'admin',
    });
    expect(ok.status).toBe(303);
    expect((await w.p.storage.users.byEmail('fay@example.com'))?.role).toBe('admin');
  });

  it('refuses bad input and a duplicate email on the form, never echoing hostile text as markup', async () => {
    const w = await world();
    const bad = await post(w.b, '/admin/users', w.csrf.b, {
      name: HOSTILE,
      email: 'not-an-email',
      role: 'member',
    });
    expect(bad.status).toBe(422);
    expect(bad.text).not.toContain(HOSTILE);
    const dup = await post(w.b, '/admin/users', w.csrf.b, {
      name: 'Another Cal',
      email: 'cal@example.com',
      role: 'member',
    });
    expect(dup.status).toBe(409);
    expect(dup.text).toContain('conflicts');
    expect(await w.p.storage.users.count()).toBe(3);
  });
});

describe('roles, disabling and erasing: the owner boundaries', () => {
  it('lets an owner promote and demote, ending the sessions of a demoted person', async () => {
    const w = await world();
    const up = await post(w.a, `/admin/users/${w.cal.id}/role`, w.csrf.a, { role: 'admin' });
    expect([up.status, flashOf(up.location)]).toEqual([303, 'saved']);
    expect((await w.p.storage.users.get(w.cal.id))?.role).toBe('admin');
    expect((await w.c.fetch('/admin/users')).status).toBe(200); // the new role applies at once
    const down = await post(w.a, `/admin/users/${w.ben.id}/role`, w.csrf.a, { role: 'member' });
    expect(flashOf(down.location)).toBe('saved');
    expect((await w.p.storage.users.get(w.ben.id))?.role).toBe('member');
    expect(await w.p.storage.sessions.countForUser(w.ben.id)).toBe(0);
    expect((await w.b.fetch('/admin/users')).status).toBe(303); // signed out
    const rows = await audit(w.p, 'user.update');
    expect(rows.map((r) => [r.outcome, r.targetId])).toEqual(
      expect.arrayContaining([
        ['ok', w.cal.id],
        ['ok', w.ben.id],
      ]),
    );
  });

  it('refuses an admin every change to an admin or an owner and every promotion, with refused audit rows', async () => {
    const w = await world();
    const eli = await w.p.user('eli@example.com', 'admin', 'Eli');
    const attempts: Array<[string, string, Record<string, string>]> = [
      [`/admin/users/${w.ada.id}/role`, 'user.update', { role: 'member' }],
      [`/admin/users/${eli.id}/role`, 'user.update', { role: 'member' }],
      [`/admin/users/${w.cal.id}/role`, 'user.update', { role: 'admin' }],
      [`/admin/users/${w.ada.id}/disable`, 'user.update', { confirm: 'yes' }],
      [`/admin/users/${eli.id}/disable`, 'user.update', { confirm: 'yes' }],
      [`/admin/users/${w.ada.id}/erase`, 'user.erase', { confirm: 'yes' }],
      [`/admin/users/${w.cal.id}/erase`, 'user.erase', { confirm: 'yes' }],
      [`/admin/users/${w.ada.id}/unbind`, 'identity.unbind', { confirm: 'yes' }],
      [`/admin/users/${eli.id}/unbind`, 'identity.unbind', { confirm: 'yes' }],
      [`/admin/users/${w.ada.id}/sessions`, 'session.revoke', { confirm: 'yes' }],
    ];
    for (const [path, action, form] of attempts) {
      const r = await post(w.b, path, w.csrf.b, form);
      expect(flashOf(r.location), path).toBe('not_allowed');
      const target = path.split('/')[3];
      expect(
        (await audit(w.p, action)).some(
          (x) => x.outcome === 'refused' && x.targetId === target && x.userId === w.ben.id,
        ),
        path,
      ).toBe(true);
    }
    expect(await w.p.storage.users.get(w.ada.id)).toMatchObject({ role: 'owner' });
    expect((await w.p.storage.users.get(w.ada.id))?.disabledAt).toBeUndefined();
    expect((await w.p.storage.users.get(w.cal.id))?.role).toBe('member');
    expect((await w.p.storage.users.get(w.cal.id))?.name).toBe('Cal Pier'); // not erased
    expect(await w.p.storage.identities.byUser(w.ada.id)).toBeDefined();
    expect(await w.p.storage.sessions.countForUser(w.ada.id)).toBe(1);
  });

  it('lets an admin disable and enable a member, ending their sessions, with the sessions gone in the same change', async () => {
    const w = await world();
    const gone = await post(w.b, `/admin/users/${w.cal.id}/disable`, w.csrf.b, { confirm: 'yes' });
    expect(flashOf(gone.location)).toBe('disabled');
    expect(await w.p.storage.sessions.countForUser(w.cal.id)).toBe(0);
    expect((await w.c.fetch('/account')).status).toBe(303);
    expect((await w.p.browser().signIn('oidc', CAL)).location).toMatch(/notice=refused/);
    const back = await post(w.b, `/admin/users/${w.cal.id}/enable`, w.csrf.b);
    expect(flashOf(back.location)).toBe('enabled');
    expect((await w.p.storage.users.get(w.cal.id))?.disabledAt).toBeUndefined();
  });

  it('refuses a danger action without confirm=yes and changes nothing', async () => {
    const w = await world();
    for (const action of ['disable', 'erase', 'unbind', 'sessions']) {
      const r = await post(w.a, `/admin/users/${w.cal.id}/${action}`, w.csrf.a);
      expect([r.status, flashOf(r.location)], action).toEqual([303, 'confirm_needed']);
    }
    const t = await w.p.storage.users.get(w.cal.id);
    expect(t?.disabledAt).toBeUndefined();
    expect(t?.name).toBe('Cal Pier');
    expect(await w.p.storage.identities.byUser(w.cal.id)).toBeDefined();
    expect(await w.p.storage.sessions.countForUser(w.cal.id)).toBe(1);
  });

  it('erases for an owner only: identity, sessions, tokens and grants go, the row stays as erased', async () => {
    const w = await world();
    const s = await w.p.seed({ slug: 'harbor-west' });
    await w.p.storage.grants.create(
      {
        workspaceId: s.workspace.id,
        userId: w.cal.id,
        groups: ['orders'],
        customerData: false,
        accounting: false,
      },
      w.p.clock.now(),
    );
    const r = await post(w.a, `/admin/users/${w.cal.id}/erase`, w.csrf.a, { confirm: 'yes' });
    expect([r.status, r.location]).toEqual([303, '/admin/users?flash=erased']);
    const gone = await w.p.storage.users.get(w.cal.id);
    expect(gone).toMatchObject({ name: '(erased)' });
    expect(gone?.disabledAt).toBeDefined();
    expect(await w.p.storage.identities.byUser(w.cal.id)).toBeUndefined();
    expect(await w.p.storage.sessions.countForUser(w.cal.id)).toBe(0);
    expect((await w.p.storage.grants.list({ userId: w.cal.id })).items).toHaveLength(0);
    expect((await audit(w.p, 'user.erase'))[0]).toMatchObject({
      outcome: 'ok',
      userId: w.ada.id,
      targetId: w.cal.id,
    });
    // same semantics as the API: the erased person's page still opens
    expect((await w.a.fetch(`/admin/users/${w.cal.id}`)).text).toContain('(erased)');
  });

  it('never lets anyone change their own role, and keeps the last enabled owner', async () => {
    const w = await world();
    const own = await post(w.a, `/admin/users/${w.ada.id}/role`, w.csrf.a, { role: 'member' });
    expect(flashOf(own.location)).toBe('own_role');
    expect((await w.p.storage.users.get(w.ada.id))?.role).toBe('owner');
    const other = await w.p.user('eli@example.com', 'owner', 'Eli');
    const ownUp = await post(w.a, `/admin/users/${w.ada.id}/role`, w.csrf.a, { role: 'owner' });
    expect(flashOf(ownUp.location)).toBe('saved'); // same role: nothing to change
    // with a second owner Ada may disable him, and then she is the last enabled owner
    expect(
      flashOf((await post(w.a, `/admin/users/${other.id}/disable`, w.csrf.a, { confirm: 'yes' })).location),
    ).toBe('disabled');
    const disable = await post(w.a, `/admin/users/${w.ada.id}/disable`, w.csrf.a, { confirm: 'yes' });
    expect(flashOf(disable.location)).toBe('last_owner');
    const erase = await post(w.a, `/admin/users/${w.ada.id}/erase`, w.csrf.a, { confirm: 'yes' });
    expect(flashOf(erase.location)).toBe('last_owner');
    expect(await w.p.storage.users.get(w.ada.id)).toMatchObject({ role: 'owner', name: 'Ada Harbor' });
    expect((await w.p.storage.users.get(w.ada.id))?.disabledAt).toBeUndefined();
    expect(await w.p.storage.sessions.countForUser(w.ada.id)).toBe(1);
    // the same person cannot demote an admin's... and a demoted last owner is impossible: only an owner can demote one
    expect((await w.a.fetch('/admin/users')).status).toBe(200);
  });

  it('asks for a fresh sign-in before roles, disabling and erasing', async () => {
    const w = await world();
    w.p.clock.advance(11 * MIN);
    // keep the sessions alive: the idle limit is 30 minutes
    for (const [path, form] of [
      [`/admin/users/${w.cal.id}/role`, { role: 'admin' }],
      [`/admin/users/${w.cal.id}/disable`, { confirm: 'yes' }],
      [`/admin/users/${w.cal.id}/erase`, { confirm: 'yes' }],
      [`/admin/users/${w.cal.id}/unbind`, { confirm: 'yes' }],
    ] as const) {
      const r = await post(w.a, path, w.csrf.a, form);
      expect([r.status, r.location], path).toEqual([
        303,
        `/auth/reauth?return=${encodeURIComponent(`/admin/users/${w.cal.id}`)}`,
      ]);
    }
    expect((await w.p.storage.users.get(w.cal.id))?.role).toBe('member');
  });
});

describe('unbinding an identity and ending sessions', () => {
  it('unbinds a member for an admin: identity and sessions go, audit says so, the next sign-in binds again', async () => {
    const w = await world();
    const r = await post(w.b, `/admin/users/${w.cal.id}/unbind`, w.csrf.b, { confirm: 'yes' });
    expect(flashOf(r.location)).toBe('unbound');
    expect(await w.p.storage.identities.byUser(w.cal.id)).toBeUndefined();
    expect(await w.p.storage.sessions.countForUser(w.cal.id)).toBe(0);
    expect((await w.c.fetch('/account')).status).toBe(303);
    expect((await audit(w.p, 'identity.unbind'))[0]).toMatchObject({
      outcome: 'ok',
      userId: w.ben.id,
      targetId: w.cal.id,
    });
    // nothing left to unbind: a fixed "no longer exists", and a refused row
    const again = await post(w.b, `/admin/users/${w.cal.id}/unbind`, w.csrf.b, { confirm: 'yes' });
    expect(flashOf(again.location)).toBe('not_found');
    expect((await w.p.browser().signIn('oidc', CAL)).status).toBe(303);
    expect(await w.p.storage.identities.byUser(w.cal.id)).toBeDefined();
  });

  it('lets an owner unbind an admin, and an admin only members', async () => {
    const w = await world();
    const r = await post(w.a, `/admin/users/${w.ben.id}/unbind`, w.csrf.a, { confirm: 'yes' });
    expect(flashOf(r.location)).toBe('unbound');
    expect(await w.p.storage.identities.byUser(w.ben.id)).toBeUndefined();
    expect(await w.p.storage.sessions.countForUser(w.ben.id)).toBe(0);
  });

  it('is also an admin API route through the same operation, with the same boundary', async () => {
    const w = await world();
    const mint = async (u: UserRecord): Promise<string> => {
      const text = newToken('admin', w.p.deps.random);
      await w.p.storage.tokens.create(
        {
          kind: 'admin',
          userId: u.id,
          name: 'ci',
          hash: await hashToken(text),
          expiresAt: w.p.clock.now() + 3_600_000,
        },
        w.p.clock.now(),
      );
      return text;
    };
    const call = (token: string, id: string) =>
      w.p.request(`/admin/api/v1/users/${id}/unbind`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      });
    const adminToken = await mint(w.ben);
    const ownerToken = await mint(w.ada);
    expect((await call(adminToken, w.ada.id)).status).toBe(403);
    expect(await w.p.storage.identities.byUser(w.ada.id)).toBeDefined();
    expect((await call(adminToken, w.cal.id)).status).toBe(204);
    expect(await w.p.storage.identities.byUser(w.cal.id)).toBeUndefined();
    expect((await call(adminToken, w.cal.id)).status).toBe(404);
    expect((await call(ownerToken, w.ben.id)).status).toBe(204);
    expect(await w.p.storage.sessions.countForUser(w.ben.id)).toBe(0);
    const rows = await audit(w.p, 'identity.unbind');
    expect(rows.map((r) => r.outcome).sort()).toEqual(['ok', 'ok', 'refused', 'refused']);
  });

  it('ends all sessions of a person on request, as a session.revoke row, and not those of other people', async () => {
    const w = await world();
    const second = w.p.browser();
    await second.signIn('oidc', CAL);
    expect(await w.p.storage.sessions.countForUser(w.cal.id)).toBe(2);
    expect((await w.b.fetch(`/admin/users/${w.cal.id}`)).text).toContain('Live sessions (2)');
    const r = await post(w.b, `/admin/users/${w.cal.id}/sessions`, w.csrf.b, { confirm: 'yes' });
    expect(flashOf(r.location)).toBe('sessions_ended');
    expect(await w.p.storage.sessions.countForUser(w.cal.id)).toBe(0);
    expect((await second.fetch('/account')).status).toBe(303);
    expect((await w.b.fetch('/admin/users')).status).toBe(200);
    expect((await audit(w.p, 'session.revoke'))[0]).toMatchObject({
      outcome: 'ok',
      userId: w.ben.id,
      targetId: w.cal.id,
    });
    // an admin cannot end an owner's sessions; an owner can end an admin's
    expect(
      flashOf((await post(w.b, `/admin/users/${w.ada.id}/sessions`, w.csrf.b, { confirm: 'yes' })).location),
    ).toBe('not_allowed');
    expect(
      flashOf((await post(w.a, `/admin/users/${w.ben.id}/sessions`, w.csrf.a, { confirm: 'yes' })).location),
    ).toBe('sessions_ended');
  });
});

describe('tokens', () => {
  const device = async (w: World, name: string, userId = w.cal.id) => {
    const s = await w.p.storage.workspaces.bySlug('harbor-east');
    const space = s ?? (await w.p.seed({ slug: 'harbor-east' })).workspace;
    return w.p.storage.tokens.create(
      {
        kind: 'device',
        userId,
        workspaceId: space.id,
        name,
        hash: await hashToken(newToken('device', w.p.deps.random)),
        expiresAt: w.p.clock.now() + 86_400_000,
      },
      w.p.clock.now(),
    );
  };

  it('lists tokens with keyset paging and filters, and never shows a hash', async () => {
    const w = await world();
    const made = [];
    for (let i = 0; i < 28; i++) made.push(await device(w, `laptop ${i}`));
    const admin = await w.p.storage.tokens.create(
      {
        kind: 'admin',
        userId: w.ben.id,
        name: HOSTILE,
        hash: await hashToken('mba_x'),
        expiresAt: w.p.clock.now() + 1e9,
      },
      w.p.clock.now(),
    );
    const first = await w.b.fetch('/admin/tokens');
    const next = /href="(\/admin\/tokens\?after=[^"]+)"/.exec(first.text)?.[1]?.replaceAll('&amp;', '&');
    expect(next).toBeDefined();
    const second = await w.b.fetch(next ?? '');
    const ids = (t: string): string[] =>
      [...t.matchAll(/href="\/admin\/tokens\/(tkn_[a-z2-7]+)"/g)].map((m) => m[1] ?? '');
    expect(new Set([...ids(first.text), ...ids(second.text)]).size).toBe(30); // 28 made here, the seeded one and the admin token
    expect(second.text).not.toMatch(/href="\/admin\/tokens\?after=/);
    for (const t of [...made, admin]) expect(first.text + second.text).not.toContain(t.hash);
    expect(ids((await w.b.fetch('/admin/tokens?kind=admin')).text)).toEqual([admin.id]);
    expect((await w.b.fetch('/admin/tokens?kind=admin')).text).not.toContain(HOSTILE);
    expect(ids((await w.b.fetch(`/admin/tokens?user=${w.ben.id}`)).text)).toEqual([admin.id]);
    const ws = (await w.p.storage.workspaces.bySlug('harbor-east'))?.id ?? '';
    expect(ids((await w.b.fetch(`/admin/tokens?workspace=${ws}&kind=device`)).text).length).toBeGreaterThan(
      0,
    );
    const bad = await w.b.fetch('/admin/tokens?user=<x>&kind=weird');
    expect(bad.status).toBe(200);
    expect(bad.text).toContain('not valid');
    expect(bad.text).not.toContain('&lt;x&gt;');
    const page = await w.b.fetch(`/admin/tokens/${admin.id}`);
    expect(page.text).toContain('&lt;script&gt;');
    expect(page.text).not.toContain(admin.hash);
  });

  it('revokes a device token for an admin, with confirmation, and the token stops working', async () => {
    const w = await world();
    const s = await w.p.seed({ slug: 'harbor-east' });
    expect(
      (await w.p.mcp(`/w/${s.slug}/mcp`, s.token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status,
    ).toBe(200);
    expect(flashOf((await post(w.b, `/admin/tokens/${s.tokenId}/revoke`, w.csrf.b)).location)).toBe(
      'confirm_needed',
    );
    const r = await post(w.b, `/admin/tokens/${s.tokenId}/revoke`, w.csrf.b, { confirm: 'yes' });
    expect([r.status, r.location]).toEqual([303, `/admin/tokens/${s.tokenId}?flash=revoked`]);
    expect((await w.p.storage.tokens.get(s.tokenId))?.revokedAt).toBeDefined();
    expect(
      (await w.p.mcp(`/w/${s.slug}/mcp`, s.token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status,
    ).toBe(401);
    expect((await audit(w.p, 'token.revoke'))[0]).toMatchObject({
      outcome: 'ok',
      userId: w.ben.id,
      targetId: s.tokenId,
    });
    expect((await w.b.fetch(`/admin/tokens/${s.tokenId}`)).text).not.toContain('/revoke');
  });

  it('lets only an owner revoke someone else’s admin token, after a fresh sign-in', async () => {
    const w = await world();
    const mine = await w.p.storage.tokens.create(
      {
        kind: 'admin',
        userId: w.ada.id,
        name: 'ci',
        hash: await hashToken('mba_ada'),
        expiresAt: w.p.clock.now() + 1e9,
      },
      w.p.clock.now(),
    );
    const refused = await post(w.b, `/admin/tokens/${mine.id}/revoke`, w.csrf.b, { confirm: 'yes' });
    expect(flashOf(refused.location)).toBe('not_allowed');
    expect((await w.p.storage.tokens.get(mine.id))?.revokedAt).toBeUndefined();
    expect(
      (await audit(w.p, 'token.revoke')).some((r) => r.outcome === 'refused' && r.userId === w.ben.id),
    ).toBe(true);
    expect((await w.b.fetch(`/admin/tokens/${mine.id}`)).text).not.toContain(`${mine.id}/revoke`);
    w.p.clock.advance(11 * MIN);
    const stale = await post(w.a, `/admin/tokens/${mine.id}/revoke`, w.csrf.a, { confirm: 'yes' });
    expect(stale.status).toBe(303);
    // back to the form's page after signing in again (reauthRedirect)
    expect(stale.location).toMatch(/^\/auth\/reauth\?return=%2Fadmin%2F/);
    await w.a.signIn('oidc', ADA, { reauth: true });
    const ok = await post(w.a, `/admin/tokens/${mine.id}/revoke`, await csrfOf(w.a), { confirm: 'yes' });
    expect(flashOf(ok.location)).toBe('revoked');
    expect((await w.p.storage.tokens.get(mine.id))?.revokedAt).toBeDefined();
  });

  it('creates a device token on behalf of a person with a grant (owners only) and shows it once, never anywhere else', async () => {
    const w = await world();
    const s = await w.p.seed({ slug: 'harbor-east', email: 'gus@example.com' });
    const form = { email: 'gus@example.com', workspace: 'harbor-east', name: 'laptop', days: '30' };
    const r = await post(w.a, '/admin/tokens', w.csrf.a, form);
    expect(r.status).toBe(200);
    expect(r.res.headers.get('cache-control')).toBe('no-store');
    const text = /<code id="new-token">([^<]+)<\/code>/.exec(r.text)?.[1] ?? '';
    expect(text).toMatch(/^mbd_/);
    const hash = await hashToken(text);
    const made = (await w.p.storage.tokens.list({ userId: s.userId, limit: 10 })).items.find(
      (t) => t.hash === hash,
    );
    expect(made).toMatchObject({ kind: 'device', workspaceId: s.workspace.id });
    expect(made?.expiresAt).toBe(w.p.clock.now() + 30 * 86_400_000);
    expect((await audit(w.p, 'token.create'))[0]).toMatchObject({
      outcome: 'ok',
      userId: w.ada.id,
      workspaceId: s.workspace.id,
    });
    expect(
      (await w.p.mcp(`/w/harbor-east/mcp`, text, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status,
    ).toBe(200);
    // the text is in that one response only
    for (const path of ['/admin/tokens', `/admin/tokens/${made?.id}`, `/admin/users/${s.userId}`])
      expect((await w.a.fetch(path)).text).not.toContain(text);
    expect(w.p.seen.filter((x) => x.includes(text))).toHaveLength(1);
    expect(w.p.logs.join('\n')).not.toContain(text);
    // a prefilled form from the person's page keeps the id out of the visible fields
    const prefilled = await w.a.fetch(`/admin/tokens/new?user=${s.userId}`);
    expect(prefilled.text).toContain('gus@example.com');
    expect(prefilled.text).toContain(`name="userId" value="${s.userId}"`);
  });

  it('refuses a token without a grant, for an unknown person, or with bad numbers, and writes none', async () => {
    const w = await world();
    await w.p.seed({ slug: 'harbor-east', email: 'gus@example.com' });
    const before = (await w.p.storage.tokens.list({ limit: 100 })).items.length;
    for (const form of [
      { email: 'cal@example.com', workspace: 'harbor-east', name: 'x', days: '' }, // no grant
      { email: 'nobody@example.com', workspace: 'harbor-east', name: 'x', days: '' },
      { email: 'gus@example.com', workspace: 'no-such', name: 'x', days: '' },
      { email: 'gus@example.com', workspace: 'harbor-east', name: '', days: '' },
      { email: 'gus@example.com', workspace: 'harbor-east', name: 'x', days: '9999' },
    ]) {
      const r = await post(w.a, '/admin/tokens', w.csrf.a, form);
      expect(r.status, JSON.stringify(form)).toBe(422);
      expect(r.text).not.toMatch(/mbd_/);
    }
    // an admin token cannot be asked for through this form: it makes a device token or nothing
    const asked = await post(w.a, '/admin/tokens', w.csrf.a, {
      email: 'ben@example.com',
      workspace: '',
      name: 'x',
      kind: 'admin',
    });
    expect(asked.status).toBe(422);
    expect((await w.p.storage.tokens.list({ limit: 100 })).items).toHaveLength(before);
    expect((await w.p.storage.tokens.list({ kind: 'admin', limit: 100 })).items).toHaveLength(0);
  });

  it('offers the workspaces to choose from and says which field is wrong', async () => {
    const w = await world();
    const s = await w.p.seed({ slug: 'harbor-east', email: 'gus@example.com' });
    await w.p.storage.workspaces.create(
      {
        slug: 'mine',
        name: 'Mine',
        mode: 'personal',
        instanceId: s.workspace.instanceId,
        role: 'operator',
        groups: ['core'],
        customerData: false,
        accounting: false,
      },
      w.p.clock.now(),
    );
    const options = (t: string): string[] =>
      [...t.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1] ?? '');
    // a personal workspace is offered only to the person it would be for
    expect(options((await w.a.fetch('/admin/tokens/new')).text)).toEqual(['', 'harbor-east']);
    expect(options((await w.a.fetch(`/admin/tokens/new?user=${w.ada.id}`)).text).sort()).toEqual([
      '',
      'harbor-east',
      'mine',
    ]);

    const good = { email: 'gus@example.com', workspace: 'harbor-east', name: 'laptop', days: '' };
    const wrong = async (change: Partial<typeof good>): Promise<string[]> => {
      const r = await post(w.a, '/admin/tokens', w.csrf.a, { ...good, ...change });
      expect(r.status).toBe(422);
      return [...r.text.matchAll(/id="([a-z]+)-error"/g)].map((m) => m[1] ?? '');
    };
    expect(await wrong({ email: 'nobody@example.com' })).toEqual(['email']);
    expect(await wrong({ workspace: '' })).toEqual(['workspace']);
    expect(await wrong({ workspace: 'no-such' })).toEqual(['workspace']);
    expect(await wrong({ name: '' })).toEqual(['name']);
    expect(await wrong({ name: 'lap\u200btop' })).toEqual(['name']);
    expect(await wrong({ days: '9999' })).toEqual(['days']);
    expect(await wrong({ workspace: 'no-such', days: '0' })).toEqual(['workspace', 'days']);
    const noGrant = await post(w.a, '/admin/tokens', w.csrf.a, { ...good, email: 'cal@example.com' });
    expect(noGrant.text).toContain('has no grant on this workspace');
    // what was entered is kept
    expect(noGrant.text).toMatch(/<option value="harbor-east" selected/);
    // a disabled person fixed in the form has no email field, but the reason is still shown
    await w.p.storage.users.update(s.userId, { disabledAt: w.p.clock.now() });
    const disabled = await post(w.a, '/admin/tokens', w.csrf.a, { ...good, userId: s.userId });
    expect(disabled.text).toContain('This person is disabled.');
  });

  it('asks for the slug when there are too many workspaces to list, in any letter case', async () => {
    const w = await world();
    const s = await w.p.seed({ slug: 'harbor-east', email: 'gus@example.com' });
    const { id: _id, createdAt: _at, ...copy } = s.workspace;
    for (let i = 0; i < 100; i++)
      await w.p.storage.workspaces.create(
        { ...copy, slug: `extra-${i}`, name: `Extra ${i}` },
        w.p.clock.now(),
      );
    const page = await w.a.fetch('/admin/tokens/new');
    expect(page.text).not.toContain('<select');
    expect(page.text).toMatch(/<input id="workspace"/);
    const r = await post(w.a, '/admin/tokens', w.csrf.a, {
      email: 'gus@example.com',
      workspace: 'Harbor-East',
      name: 'laptop',
    });
    expect(r.status).toBe(200);
  });

  it('lets an admin make a device token for themself only: the form offers no one else, a forged target is refused with a row', async () => {
    const w = await world();
    const s = await w.p.seed({ slug: 'harbor-east', email: 'gus@example.com' });
    await w.p.storage.grants.create(
      {
        workspaceId: s.workspace.id,
        userId: w.ben.id,
        groups: ['core'],
        customerData: false,
        accounting: false,
      },
      w.p.clock.now(),
    );
    // the form: no email field, no way to name someone else, even with ?user=
    for (const path of ['/admin/tokens/new', `/admin/tokens/new?user=${s.userId}`]) {
      const form = await w.b.fetch(path);
      expect(form.status).toBe(200);
      expect(form.text).not.toContain('name="email"');
      expect(form.text).toContain(`name="userId" value="${w.ben.id}"`);
      expect(form.text).not.toContain(s.userId);
    }
    // the person's page offers the button for themself only
    expect((await w.b.fetch(`/admin/users/${s.userId}`)).text).not.toContain(
      'Create a device token for this person',
    );
    expect((await w.b.fetch(`/admin/users/${w.ben.id}`)).text).toContain(
      'Create a device token for this person',
    );
    expect((await w.a.fetch(`/admin/users/${s.userId}`)).text).toContain(
      'Create a device token for this person',
    );
    // for themself: fine
    const mine = await post(w.b, '/admin/tokens', w.csrf.b, { workspace: 'harbor-east', name: 'laptop' });
    expect(mine.status).toBe(200);
    expect(mine.text).toMatch(/mbd_/);
    // a forged form naming Gus is ignored: the token is Ben's, never Gus's
    const forged = await post(w.b, '/admin/tokens', w.csrf.b, {
      userId: s.userId,
      email: 'gus@example.com',
      workspace: 'harbor-east',
      name: 'forged',
    });
    expect(forged.status).toBe(200);
    const gus = (await w.p.storage.tokens.list({ userId: s.userId, kind: 'device', limit: 100 })).items;
    expect(gus.map((t) => t.name)).not.toContain('forged');
    expect(
      (await w.p.storage.tokens.list({ userId: w.ben.id, kind: 'device', limit: 100 })).items
        .map((t) => t.name)
        .sort(),
    ).toEqual(['forged', 'laptop']);
  });

  it('asks an owner to sign in again before a token for someone else, and a personal workspace never allows it', async () => {
    const w = await world();
    const s = await w.p.seed({ slug: 'harbor-east', email: 'gus@example.com' });
    const form = { email: 'gus@example.com', workspace: 'harbor-east', name: 'laptop' };
    w.p.clock.advance(11 * MIN);
    const stale = await post(w.a, '/admin/tokens', w.csrf.a, form);
    expect(stale.status).toBe(303);
    // back to the form's page after signing in again (reauthRedirect)
    expect(stale.location).toMatch(/^\/auth\/reauth\?return=%2Fadmin%2F/);
    expect(
      (await w.p.storage.tokens.list({ userId: s.userId, kind: 'device', limit: 100 })).items,
    ).toHaveLength(1); // the seeded one
    await w.a.signIn('oidc', ADA, { reauth: true });
    const ok = await post(w.a, '/admin/tokens', await csrfOf(w.a), form);
    expect(ok.status).toBe(200);
    // personal workspace: refused for the owner, row left, no token
    const inst = await w.p.storage.instances.byName('harbor');
    const personal = await w.p.storage.workspaces.create(
      {
        slug: 'mine',
        name: 'Mine',
        mode: 'personal',
        instanceId: (inst as { id: string }).id,
        role: 'operator',
        groups: ['core'],
        customerData: false,
        accounting: false,
      },
      w.p.clock.now(),
    );
    await w.p.storage.grants.create(
      {
        workspaceId: personal.id,
        userId: s.userId,
        groups: ['core'],
        customerData: false,
        accounting: false,
      },
      w.p.clock.now(),
    );
    const before = (await w.p.storage.tokens.list({ limit: 100 })).items.length;
    const refused = await post(w.a, '/admin/tokens', await csrfOf(w.a), { ...form, workspace: 'mine' });
    expect([refused.status, flashOf(refused.location)]).toEqual([303, 'not_allowed']);
    expect((await w.p.storage.tokens.list({ limit: 100 })).items).toHaveLength(before);
    expect((await audit(w.p, 'token.create')).filter((r) => r.outcome === 'refused')).toHaveLength(1);
  });
});

describe('what the pages never contain', () => {
  it('has no session secret, subject, token hash or sealed key on any people page', async () => {
    const w = await world();
    const s = await w.p.seed({ slug: 'harbor-east' });
    for (const path of [
      '/admin/users',
      `/admin/users/${w.cal.id}`,
      `/admin/users/${w.ada.id}`,
      '/admin/tokens',
      `/admin/tokens/${s.tokenId}`,
    ])
      await w.a.fetch(path);
    const pages = w.p.seen.join('\n');
    const session = (await w.p.storage.sessions.recentForUser(w.cal.id))[0];
    expect(pages).not.toContain(session?.secretHash ?? 'unreachable');
    expect(pages).not.toContain('sub-cal');
    expect(pages).not.toContain((await w.p.storage.tokens.get(s.tokenId))?.hash ?? 'unreachable');
    expect(pages).not.toContain(s.token);
  });
});
