// SPDX-License-Identifier: Apache-2.0
// Connected apps in the panel (ADR-0023, P5-07): the /admin/oauth screen for owners and admins, disabling and enabling
// apps, the owner's DCR switch, and a person's own OAuth devices on the account screen.
import type { AuditRecord, UserRecord, WorkspaceRecord } from '@mirakl-bridge/storage';
import { describe, expect, it } from 'vitest';
import { DCR_SETTING_KEY } from '../src/oauth/settings.ts';
import { cimdClient, dcrClient, oauthDevice } from './oauth-fixtures.ts';
import { ADA, BEN, type Browser, type FakePerson, type Panel, panel } from './panel-harness.ts';

const CAL: FakePerson = { sub: 'sub-cal', email: 'cal@example.com', name: 'Cal Pier' };
const DAN: FakePerson = { sub: 'sub-dan', email: 'dan@example.com', name: 'Dan Quay' };
const MIN = 60_000;
const SECRET_HASH = 'ab'.repeat(32);

const csrfOf = async (b: Browser): Promise<string> =>
  /name="_csrf" value="([^"]+)"/.exec((await b.fetch('/account')).text)?.[1] ?? '';

const post = (b: Browser, path: string, csrf: string, form: Record<string, string> = {}) =>
  b.fetch(path, { method: 'POST', form: { _csrf: csrf, ...form } });

const flashOf = (location: string | null): string | null =>
  new URL(location ?? '/', 'https://x.test').searchParams.get('flash');

const audit = async (p: Panel, action: string): Promise<AuditRecord[]> =>
  (await p.storage.audit.list({ limit: 100 })).items.filter((r) => r.action === action);

interface World {
  p: Panel;
  ada: UserRecord;
  ben: UserRecord;
  cal: UserRecord;
  dan: UserRecord;
  a: Browser;
  b: Browser;
  c: Browser;
  d: Browser;
  csrf: { a: string; b: string; c: string; d: string };
  ws: WorkspaceRecord;
}

async function world(served = true): Promise<World> {
  const p = await panel(served ? { config: { oauth: { enabled: true, clientHosts: [] } } } : {});
  const ada = await p.user('ada@example.com', 'owner', 'Ada Harbor');
  const ben = await p.user('ben@example.com', 'admin', 'Ben Quay');
  const cal = await p.user('cal@example.com', 'member', 'Cal Pier');
  const dan = await p.user('dan@example.com', 'member', 'Dan Quay');
  const { workspace: ws } = await p.seed({ slug: 'east' });
  for (const u of [cal, dan])
    await p.storage.grants.create(
      { workspaceId: ws.id, userId: u.id, groups: ['core'], customerData: false, accounting: false },
      p.clock.now(),
    );
  const [a, b, c, d] = [p.browser(), p.browser(), p.browser(), p.browser()] as [
    Browser,
    Browser,
    Browser,
    Browser,
  ];
  await a.signIn('oidc', ADA);
  await b.signIn('oidc', BEN);
  await c.signIn('oidc', CAL);
  await d.signIn('oidc', DAN);
  return {
    p,
    ada,
    ben,
    cal,
    dan,
    a,
    b,
    c,
    d,
    ws,
    csrf: { a: await csrfOf(a), b: await csrfOf(b), c: await csrfOf(c), d: await csrfOf(d) },
  };
}

describe('/admin/oauth access', () => {
  it('shows the screen to owners and admins, refuses members, sends the signed-out to sign-in', async () => {
    const w = await world();
    expect((await w.a.fetch('/admin/oauth')).status).toBe(200);
    expect((await w.b.fetch('/admin/oauth')).status).toBe(200);
    expect((await w.c.fetch('/admin/oauth')).status).toBe(403);
    expect((await w.p.browser().fetch('/admin/oauth')).status).toBe(303);
  });

  it('refuses members on every action and changes nothing', async () => {
    const w = await world();
    const client = await dcrClient(w.p.storage, w.p.clock.now());
    for (const [path, form] of [
      [`/admin/oauth/clients/${client.id}/disable`, { confirm: 'yes' }],
      [`/admin/oauth/clients/${client.id}/enable`, {}],
      ['/admin/oauth/dcr', { dcr: 'on' }],
    ] as const)
      expect((await post(w.c, path, w.csrf.c, form)).status, path).toBe(403);
    expect((await w.p.storage.oauth.clients.get(client.id))?.disabledAt).toBeUndefined();
    expect(await w.p.storage.settings.get(DCR_SETTING_KEY)).toBeUndefined();
  });

  it('requires the CSRF token on every action', async () => {
    const w = await world();
    const client = await dcrClient(w.p.storage, w.p.clock.now());
    for (const [path, form] of [
      [`/admin/oauth/clients/${client.id}/disable`, { confirm: 'yes' }],
      [`/admin/oauth/clients/${client.id}/enable`, {}],
      ['/admin/oauth/dcr', { dcr: 'on' }],
    ] as const) {
      expect((await post(w.a, path, 'wrong', form)).status, path).toBe(403);
      expect((await w.a.fetch(path, { method: 'POST', form })).status, path).toBe(403);
    }
    expect((await w.p.storage.oauth.clients.get(client.id))?.disabledAt).toBeUndefined();
  });
});

describe('the list', () => {
  it('shows apps with their verified host and devices, never a secret hash, and escapes hostile names', async () => {
    const w = await world();
    const cimd = await cimdClient(w.p.storage, w.p.clock.now());
    const dcr = await w.p.storage.oauth.clients.registerDcr(
      {
        clientId: 'dcr_hostile',
        name: '<script>alert(1)</script>',
        redirectUris: ['https://evil.example/cb'],
        authMethod: 'client_secret_basic',
        secretHash: SECRET_HASH,
      },
      w.p.clock.now(),
      { maxClients: 10 },
    );
    await oauthDevice(w.p.storage, w.p.clock.now(), w.cal.id, w.ws.id, cimd);
    const r = await w.b.fetch('/admin/oauth');
    expect(r.text).toContain('app.harbor-notes.example');
    expect(r.text).toContain('evil.example');
    expect(r.text).toContain(`/admin/oauth/clients/${dcr.id}/disable`);
    expect(r.text).not.toContain('<script>alert(1)</script>');
    expect(r.text).not.toContain(SECRET_HASH);
    // an admin cannot change the switch; the owner can
    expect(r.text).toContain('Only an owner can change this.');
    expect((await w.a.fetch('/admin/oauth')).text).toContain('name="dcr"');
  });

  it('pages and survives a bad cursor', async () => {
    const w = await world();
    for (let i = 0; i < 27; i++) await dcrClient(w.p.storage, w.p.clock.now() + i);
    const first = await w.a.fetch('/admin/oauth');
    const next = /href="([^"]*after=[^"]+)"/.exec(first.text)?.[1]?.replaceAll('&amp;', '&');
    expect(next).toBeDefined();
    expect((await w.a.fetch(next as string)).status).toBe(200);
    const bad = await w.a.fetch('/admin/oauth?after=%00zz');
    expect([200, 303]).toContain(bad.status);
  });

  it('lists refusals of the last 24 hours by code', async () => {
    const w = await world();
    const now = w.p.clock.now();
    for (const [action, code, at] of [
      ['oauth.refused', 'invalid_grant', now - 1000],
      ['oauth.refused', 'invalid_grant', now - 2000],
      ['oauth.replay', 'invalid_grant', now - 3000],
      ['oauth.refused', 'invalid_client', now - 2 * 86_400_000],
    ] as const)
      await w.p.storage.audit.append({
        at,
        kind: 'auth',
        action,
        outcome: 'refused',
        errorCode: code,
        requestId: 'req_x',
      });
    const r = await w.a.fetch('/admin/oauth');
    expect(r.text).toMatch(/oauth\.refused \(invalid_grant\)<\/code><\/td>\s*<td>2</);
    expect(r.text).toContain('oauth.replay (invalid_grant)');
    expect(r.text).not.toContain('invalid_client');
  });

  it('still renders when OAuth is not served, with the switch read-only and a note', async () => {
    const w = await world(false);
    await cimdClient(w.p.storage, w.p.clock.now());
    const r = await w.a.fetch('/admin/oauth');
    expect(r.status).toBe(200);
    expect(r.text).toContain('OAuth is not served');
    expect(r.text).toContain('app.harbor-notes.example');
    expect(r.text).not.toContain('name="dcr"');
  });
});

describe('disable and enable', () => {
  it('disables with the confirm box, CSRF and a fresh sign-in; revokes devices at once; audits once', async () => {
    const w = await world();
    const client = await cimdClient(w.p.storage, w.p.clock.now());
    const { device, accessHash } = await oauthDevice(w.p.storage, w.p.clock.now(), w.cal.id, w.ws.id, client);
    const url = `/admin/oauth/clients/${client.id}/disable`;
    // no confirm: nothing changes
    expect(flashOf((await post(w.b, url, w.csrf.b)).location)).toBe('confirm_needed');
    expect(await w.p.storage.oauth.access(accessHash, 'east', w.p.clock.now())).toBeDefined();
    const done = await post(w.b, url, w.csrf.b, { confirm: 'yes' });
    expect([done.status, done.location]).toEqual([303, '/admin/oauth?flash=disabled']);
    expect(await w.p.storage.oauth.access(accessHash, 'east', w.p.clock.now())).toBeUndefined();
    expect((await w.p.storage.tokens.get(device.id))?.revokedAt).toBeDefined();
    expect((await w.p.storage.oauth.clients.get(client.id))?.disabledAt).toBeDefined();
    expect(await audit(w.p, 'oauth.client.disable')).toMatchObject([
      { outcome: 'ok', userId: w.ben.id, targetId: client.id },
    ]);
    // the screen shows it as disabled with an Enable button
    expect((await w.b.fetch('/admin/oauth')).text).toContain(`/admin/oauth/clients/${client.id}/enable`);
    const on = await post(w.b, `/admin/oauth/clients/${client.id}/enable`, w.csrf.b);
    expect(on.location).toBe('/admin/oauth?flash=enabled');
    expect((await w.p.storage.oauth.clients.get(client.id))?.disabledAt).toBeUndefined();
    expect(await audit(w.p, 'oauth.client.enable')).toHaveLength(1);
    // devices stay revoked
    expect(await w.p.storage.oauth.access(accessHash, 'east', w.p.clock.now())).toBeUndefined();
  });

  it('asks for a fresh sign-in first and comes back to the screen', async () => {
    const w = await world();
    const client = await dcrClient(w.p.storage, w.p.clock.now());
    w.p.clock.advance(11 * MIN);
    const stale = await w.b.fetch(`/admin/oauth/clients/${client.id}/disable`, {
      method: 'POST',
      form: { _csrf: w.csrf.b, confirm: 'yes' },
    });
    expect(stale.status).toBe(303);
    expect(stale.location).toBe(`/auth/reauth?return=${encodeURIComponent('/admin/oauth')}`);
    expect((await w.p.storage.oauth.clients.get(client.id))?.disabledAt).toBeUndefined();
  });

  it('answers not found for an unknown or malformed id and leaves a refused row for the unknown one', async () => {
    const w = await world();
    const unknown = await post(w.a, '/admin/oauth/clients/ocl_aaaaaaaaaaaaaaaaaaaaaaaaaa/disable', w.csrf.a, {
      confirm: 'yes',
    });
    expect(flashOf(unknown.location)).toBe('not_found');
    expect(await audit(w.p, 'oauth.client.disable')).toMatchObject([{ outcome: 'refused' }]);
    expect(flashOf((await post(w.a, '/admin/oauth/clients/nope/enable', w.csrf.a)).location)).toBe(
      'not_found',
    );
  });
});

describe('the DCR switch', () => {
  it('lets an owner switch it on and off, with a fresh sign-in, and audits each change', async () => {
    const w = await world();
    const on = await post(w.a, '/admin/oauth/dcr', w.csrf.a, { dcr: 'on' });
    expect(on.location).toBe('/admin/oauth?flash=saved');
    expect(await w.p.storage.settings.get(DCR_SETTING_KEY)).toBe('on');
    expect((await w.a.fetch('/admin/oauth')).text).toMatch(/Status:[\s\S]*?on/);
    await post(w.a, '/admin/oauth/dcr', w.csrf.a, { dcr: 'off' });
    expect(await w.p.storage.settings.get(DCR_SETTING_KEY)).toBe('off');
    expect(await audit(w.p, 'oauth.dcr.set')).toMatchObject([{ outcome: 'ok' }, { outcome: 'ok' }]);
    const bad = await post(w.a, '/admin/oauth/dcr', w.csrf.a, { dcr: 'maybe' });
    expect(flashOf(bad.location)).toBe('invalid');
  });

  it('needs a recent sign-in', async () => {
    const w = await world();
    w.p.clock.advance(11 * MIN);
    const r = await post(w.a, '/admin/oauth/dcr', w.csrf.a, { dcr: 'on' });
    expect(r.location).toMatch(/^\/auth\/reauth\?return=/);
    expect(await w.p.storage.settings.get(DCR_SETTING_KEY)).toBeUndefined();
  });

  it('refuses an admin, with a refused audit row and no change', async () => {
    const w = await world();
    const r = await post(w.b, '/admin/oauth/dcr', w.csrf.b, { dcr: 'on' });
    expect(flashOf(r.location)).toBe('not_allowed');
    expect(await w.p.storage.settings.get(DCR_SETTING_KEY)).toBeUndefined();
    expect(await audit(w.p, 'oauth.dcr.set')).toMatchObject([{ outcome: 'refused', userId: w.ben.id }]);
  });
});

describe('a person’s own OAuth devices', () => {
  it('shows the app next to the device, lets the person revoke it, and only their own', async () => {
    const w = await world();
    const client = await cimdClient(w.p.storage, w.p.clock.now());
    const mine = await oauthDevice(w.p.storage, w.p.clock.now(), w.cal.id, w.ws.id, client);
    const theirs = await oauthDevice(w.p.storage, w.p.clock.now(), w.dan.id, w.ws.id, client);
    const list = await w.c.fetch('/account/devices');
    expect(list.text).toContain('Connected app: Harbor Notes (from app.harbor-notes.example)');
    expect(list.text).toContain(`/account/devices/${mine.device.id}/revoke`);
    expect(list.text).not.toContain(theirs.device.id);

    // another member's OAuth device: refused, nothing changes
    const refused = await post(w.c, `/account/devices/${theirs.device.id}/revoke`, w.csrf.c, {
      confirm: 'yes',
    });
    expect(flashOf(refused.location)).toBe('not_found');
    expect((await w.p.storage.tokens.get(theirs.device.id))?.revokedAt).toBeUndefined();
    expect(await w.p.storage.oauth.access(theirs.accessHash, 'east', w.p.clock.now())).toBeDefined();

    // the person's own: revoked at once, and the OAuth access token stops working
    expect(await w.p.storage.oauth.access(mine.accessHash, 'east', w.p.clock.now())).toBeDefined();
    const ok = await post(w.c, `/account/devices/${mine.device.id}/revoke`, w.csrf.c, { confirm: 'yes' });
    expect(flashOf(ok.location)).toBe('revoked');
    expect(await w.p.storage.oauth.access(mine.accessHash, 'east', w.p.clock.now())).toBeUndefined();
    expect(
      (await audit(w.p, 'token.revoke')).filter((r) => r.outcome === 'ok' && r.userId === w.cal.id),
    ).toHaveLength(1);
  });

  it('reads each app once per page, not once per device', async () => {
    const w = await world();
    const client = await cimdClient(w.p.storage, w.p.clock.now());
    for (let i = 0; i < 4; i++) await oauthDevice(w.p.storage, w.p.clock.now(), w.cal.id, w.ws.id, client);
    const real = w.p.storage.oauth.clients.get.bind(w.p.storage.oauth.clients);
    let reads = 0;
    (w.p.storage.oauth.clients as { get: typeof real }).get = (id) => {
      reads++;
      return real(id);
    };
    const r = await w.c.fetch('/account/devices');
    expect(r.text.match(/Connected app: Harbor Notes/g)).toHaveLength(4);
    expect(reads).toBe(1);
  });

  it('points the connect page at OAuth only when it is served', async () => {
    const on = await world(true);
    expect((await on.c.fetch('/account/connect/east')).text).toContain('Clients that support OAuth');
    const off = await world(false);
    expect((await off.c.fetch('/account/connect/east')).text).not.toContain('Clients that support OAuth');
  });
});

describe('secrets', () => {
  it('never shows a secret hash in any page or stored audit row', async () => {
    const w = await world();
    await w.p.storage.oauth.clients.registerDcr(
      {
        clientId: 'dcr_secretive',
        name: 'Quiet',
        redirectUris: ['https://quiet.example/cb'],
        authMethod: 'client_secret_basic',
        secretHash: SECRET_HASH,
      },
      w.p.clock.now(),
      { maxClients: 10 },
    );
    await w.a.fetch('/admin/oauth');
    await w.b.fetch('/admin/oauth');
    expect(await w.p.everything()).not.toContain(SECRET_HASH);
  });
});
