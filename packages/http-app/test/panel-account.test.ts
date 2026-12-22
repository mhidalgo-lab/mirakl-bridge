// SPDX-License-Identifier: Apache-2.0
// The account screens through the real app and the fake identity provider (P4-06, P4-07): the connect page and its
// device token, own devices, own personal keys, own sessions. Members act on their own rows only.

import { CLIENT_IDS } from '@mirakl-bridge/admin-ui';
import { hashToken, newToken } from '@mirakl-bridge/auth';
import type { WorkspaceRecord } from '@mirakl-bridge/storage';
import { describe, expect, it } from 'vitest';
import { FAKE_OPERATOR_KEY } from '../../core/test/harness/index.ts';
import { rpc } from './helpers.ts';
import { ADA, BEN, type Browser, type Panel, panel } from './panel-harness.ts';

const BAD_KEY = 'op-key-not-known-to-anyone-00';

interface Scene {
  readonly p: Panel;
  readonly ada: { id: string; b: Browser };
  readonly ben: { id: string; b: Browser };
  readonly pw: WorkspaceRecord;
  readonly stored: WorkspaceRecord;
  readonly hidden: WorkspaceRecord;
  csrf(b: Browser, path?: string): Promise<string>;
}

const grantOn = (p: Panel, userId: string, w: WorkspaceRecord) =>
  p.storage.grants.create(
    { workspaceId: w.id, userId, groups: ['core', 'orders'], customerData: false, accounting: false },
    p.clock.now(),
  );

async function scene(): Promise<Scene> {
  const p = await panel();
  const instance = await p.storage.instances.byName('harbor');
  if (instance === undefined) throw new Error('no instance');
  const adaUser = await p.user('ada@example.com', 'member', 'Ada Harbor');
  const benUser = await p.user('ben@example.com', 'member', 'Ben Quay');
  const mk = (slug: string, mode: 'personal' | 'pass-through') =>
    p.storage.workspaces.create(
      {
        slug,
        name: `Workspace ${slug}`,
        mode,
        instanceId: instance.id,
        role: 'operator',
        groups: ['core', 'orders'],
        customerData: false,
        accounting: false,
      },
      p.clock.now(),
    );
  const pw = await mk('personal-orders', 'personal');
  const hidden = await mk('hidden-ws', 'personal');
  const seeded = await p.seed({ slug: 'shared-stored' });
  const stored = seeded.workspace;
  await grantOn(p, adaUser.id, pw);
  await grantOn(p, adaUser.id, stored);
  await grantOn(p, benUser.id, pw);
  await grantOn(p, benUser.id, hidden);
  const ada = p.browser();
  await ada.signIn('oidc', ADA);
  const ben = p.browser();
  await ben.signIn('oidc', BEN);
  return {
    p,
    ada: { id: adaUser.id, b: ada },
    ben: { id: benUser.id, b: ben },
    pw,
    stored,
    hidden,
    async csrf(b, path = '/account') {
      return /name="_csrf" value="([^"]+)"/.exec((await b.fetch(path)).text)?.[1] ?? '';
    },
  };
}

const flashOf = (location: string | null): string | null =>
  location === null ? null : new URL(location, 'https://x.invalid').searchParams.get('flash');
const TOKEN_RE = /mbd_[A-Za-z0-9_-]{43}/;

describe('/account: the person’s workspaces', () => {
  it('lists only workspaces the person has a grant on, with a link to each connect page', async () => {
    const s = await scene();
    const r = await s.ada.b.fetch('/account');
    expect(r.status).toBe(200);
    expect(r.text).toContain('/account/connect/personal-orders');
    expect(r.text).toContain('/account/connect/shared-stored');
    expect(r.text).not.toContain('hidden-ws');
    expect(r.text).toContain('needs your key');
    expect(r.res.headers.get('cache-control')).toBe('no-store');
  });

  it('is for signed-in people only', async () => {
    const s = await scene();
    const anon = s.p.browser();
    for (const path of ['/account', '/account/devices', '/account/keys', '/account/sessions'])
      expect((await anon.fetch(path)).status, path).toBe(303);
    expect((await anon.fetch('/account')).location).toContain('/auth/sign-in');
  });

  it('pages with a keyset cursor, a fixed page size and no total', async () => {
    const s = await scene();
    for (let i = 0; i < 30; i++) {
      const w = await s.p.storage.workspaces.create(
        {
          slug: `bulk-${String(i).padStart(2, '0')}`,
          name: `Bulk ${i}`,
          mode: 'personal',
          instanceId: s.pw.instanceId,
          role: 'operator',
          groups: ['core'],
          customerData: false,
          accounting: false,
        },
        s.p.clock.now() + i,
      );
      await s.p.storage.grants.create(
        { workspaceId: w.id, userId: s.ada.id, groups: ['core'], customerData: false, accounting: false },
        s.p.clock.now() + i,
      );
    }
    const first = await s.ada.b.fetch('/account');
    const next = /href="(\/account\?after=[^"]+)"/.exec(first.text)?.[1];
    expect(next).toBeDefined();
    expect(first.text.match(/\/account\/connect\//g)).toHaveLength(25);
    const second = await s.ada.b.fetch((next as string).replaceAll('&amp;', '&'));
    expect(second.text.match(/\/account\/connect\//g)).toHaveLength(7); // 32 grants in all
    expect(second.text).not.toContain('rel="next"');
    expect((await s.ada.b.fetch('/account?after=garbage')).status).toBe(400);
  });
});

describe('/account/connect/<slug>', () => {
  it('shows the address and every client’s settings, with a placeholder and no token', async () => {
    const s = await scene();
    const r = await s.ada.b.fetch('/account/connect/shared-stored');
    expect(r.status).toBe(200);
    expect(r.text).toContain('https://mcp.example.test/w/shared-stored/mcp');
    for (const label of [
      'Claude Code',
      'Claude Desktop',
      'VS Code',
      'Cursor',
      'Windsurf',
      'Any other client',
    ])
      expect(r.text).toContain(label);
    expect(r.text).toContain('&lt;your-device-token&gt;');
    expect(r.text).toContain('Create device token');
    expect(r.text).not.toMatch(TOKEN_RE);
  });

  it('answers 404 alike for a workspace without a grant and one that does not exist', async () => {
    const s = await scene();
    const a = await s.ada.b.fetch('/account/connect/hidden-ws');
    const b = await s.ada.b.fetch('/account/connect/nope-nope');
    const c = await s.ada.b.fetch('/account/connect/BAD%20SLUG');
    expect([a.status, b.status, c.status]).toEqual([404, 404, 404]);
    expect(a.text).toBe(b.text);
    const post = await s.ada.b.fetch('/account/connect/hidden-ws', {
      method: 'POST',
      form: { _csrf: await s.csrf(s.ada.b), name: 'x' },
    });
    expect(post.status).toBe(404);
    expect(await s.p.storage.tokens.countLive(s.ada.id, 'device', s.p.clock.now())).toBe(0);
  });

  it('on a personal workspace without a key says to store one, and makes no token', async () => {
    const s = await scene();
    const r = await s.ada.b.fetch('/account/connect/personal-orders');
    expect(r.text).toContain('/account/keys');
    expect(r.text).not.toContain('Create device token');
    const post = await s.ada.b.fetch('/account/connect/personal-orders', {
      method: 'POST',
      form: { _csrf: await s.csrf(s.ada.b), name: 'laptop' },
    });
    expect([post.status, flashOf(post.location)]).toEqual([303, 'key_needed']);
    expect(await s.p.storage.tokens.countLive(s.ada.id, 'device', s.p.clock.now())).toBe(0);
  });

  it('creates a device token with CSRF, shows it once in the response itself and never redirects with it', async () => {
    const s = await scene();
    const path = '/account/connect/shared-stored';
    for (const form of [
      { name: 'x' },
      { name: 'x', _csrf: 'wrong' },
      { name: 'x', _csrf: await s.csrf(s.ben.b) },
    ]) {
      expect((await s.ada.b.fetch(path, { method: 'POST', form })).status).toBe(403);
    }
    expect(await s.p.storage.tokens.countLive(s.ada.id, 'device', s.p.clock.now())).toBe(0);

    const r = await s.ada.b.fetch(path, {
      method: 'POST',
      form: { _csrf: await s.csrf(s.ada.b), name: 'work laptop' },
    });
    expect(r.status).toBe(200);
    expect(r.location).toBeNull();
    expect(r.res.headers.get('cache-control')).toBe('no-store');
    const token = TOKEN_RE.exec(r.text)?.[0] ?? '';
    expect(token).not.toBe('');
    // The token sits inside every client's settings, once each, and in the one-time box.
    expect(r.text.split(token).length - 1).toBe(1 + CLIENT_IDS.length);
    expect(r.text).toContain('Shown once');
    expect(r.text).not.toContain('Create device token');

    // Same storage path as the admin API: hashed, 90 days, this person and workspace, audited.
    const stored = (await s.p.storage.tokens.list({ userId: s.ada.id, kind: 'device' })).items;
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ name: 'work laptop', workspaceId: s.stored.id, userId: s.ada.id });
    expect(stored[0]?.hash).toBe(await hashToken(token));
    expect(stored[0]?.expiresAt).toBe(s.p.clock.now() + 90 * 86_400_000);
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(
      (await s.p.storage.audit.list({ limit: 50 })).items.some(
        (a) => a.action === 'token.create' && a.userId === s.ada.id,
      ),
    ).toBe(true);

    // It works for MCP, and it is not in the next page load.
    const ok = await s.p.mcp('/w/shared-stored/mcp', token, rpc('tools/list'));
    expect(ok.status).toBe(200);
    expect((await s.ada.b.fetch(path)).text).not.toContain(token);
    expect((await s.ada.b.fetch('/account/devices')).text).not.toContain(token);
    expect(s.p.logs.join('\n')).not.toContain(token);
  });

  it('refuses a missing or hostile name and the eleventh live token', async () => {
    const s = await scene();
    const path = '/account/connect/shared-stored';
    const csrf = await s.csrf(s.ada.b);
    for (const name of ['', '   ', 'x'.repeat(101), 'bad\u0000name']) {
      const r = await s.ada.b.fetch(path, { method: 'POST', form: { _csrf: csrf, name } });
      expect([r.status, flashOf(r.location)], JSON.stringify(name)).toEqual([303, 'invalid']);
    }
    for (let i = 0; i < 10; i++)
      expect(
        (await s.ada.b.fetch(path, { method: 'POST', form: { _csrf: csrf, name: `d${i}` } })).status,
      ).toBe(200);
    const over = await s.ada.b.fetch(path, { method: 'POST', form: { _csrf: csrf, name: 'one too many' } });
    expect([over.status, flashOf(over.location)]).toEqual([303, 'token_limit']);
    expect(await s.p.storage.tokens.countLive(s.ada.id, 'device', s.p.clock.now())).toBe(10);
  });

  it('refuses format characters (bidi, zero-width) in a name, like control characters', async () => {
    const s = await scene();
    const csrf = await s.csrf(s.ada.b);
    for (const name of ['evil\u202Etxt.exe', 'zero\u200Bwidth', 'mark\u200Ex', 'bom\uFEFFx']) {
      const r = await s.ada.b.fetch('/account/connect/shared-stored', {
        method: 'POST',
        form: { _csrf: csrf, name },
      });
      expect([r.status, flashOf(r.location)], JSON.stringify(name)).toEqual([303, 'invalid']);
    }
    expect(await s.p.storage.tokens.countLive(s.ada.id, 'device', s.p.clock.now())).toBe(0);
  });

  it('limits how many device tokens a person can create in an hour, revoking in between or not', async () => {
    const s = await scene();
    const path = '/account/connect/shared-stored';
    const csrf = await s.csrf(s.ada.b);
    for (let i = 0; i < 20; i++) {
      const r = await s.ada.b.fetch(path, { method: 'POST', form: { _csrf: csrf, name: `d${i}` } });
      expect(r.status, `token ${i}`).toBe(200);
      const t = (await s.p.storage.tokens.list({ userId: s.ada.id, kind: 'device', limit: 100 })).items.find(
        (x) => x.name === `d${i}`,
      );
      await s.p.storage.tokens.revoke((t as { id: string }).id, s.p.clock.now());
    }
    const over = await s.ada.b.fetch(path, { method: 'POST', form: { _csrf: csrf, name: 'too many' } });
    expect([over.status, flashOf(over.location)]).toEqual([303, 'rate_limited']);
    for (let i = 0; i < 3; i++) {
      s.p.clock.advance(21 * 60_000);
      await s.ada.b.fetch('/account'); // keeps the session alive (idle limit 30 minutes)
    }
    const again = await s.ada.b.fetch(path, {
      method: 'POST',
      form: { _csrf: await s.csrf(s.ada.b), name: 'later' },
    });
    expect(again.status).toBe(200);
  });

  it('escapes a hostile workspace name', async () => {
    const s = await scene();
    const w = await s.p.storage.workspaces.create(
      {
        slug: 'hostile',
        name: '<script>alert(1)</script>"',
        mode: 'pass-through',
        instanceId: s.pw.instanceId,
        role: 'operator',
        groups: ['core'],
        customerData: false,
        accounting: false,
      },
      s.p.clock.now(),
    );
    await grantOn(s.p, s.ada.id, w);
    for (const path of ['/account', '/account/connect/hostile']) {
      const t = (await s.ada.b.fetch(path)).text;
      expect(t, path).not.toContain('<script>alert');
      expect(t, path).toContain('&lt;script&gt;');
    }
  });
});

describe('/account/devices', () => {
  async function tokenFor(s: Scene, userId: string, w: WorkspaceRecord, name: string) {
    const token = newToken('device');
    const rec = await s.p.storage.tokens.create(
      {
        kind: 'device',
        userId,
        workspaceId: w.id,
        name,
        hash: await hashToken(token),
        expiresAt: s.p.clock.now() + 86_400_000,
      },
      s.p.clock.now(),
    );
    return { token, id: rec.id };
  }

  it('lists only the person’s own tokens, never a token text', async () => {
    const s = await scene();
    const mine = await tokenFor(s, s.ada.id, s.stored, 'my-laptop');
    await tokenFor(s, s.ben.id, s.pw, 'bens-secret-phone');
    const r = await s.ada.b.fetch('/account/devices');
    expect(r.text).toContain('my-laptop');
    expect(r.text).not.toContain('bens-secret-phone');
    expect(r.text).not.toContain(mine.token);
    expect(r.text).toContain(`/account/devices/${mine.id}/revoke`);
  });

  it('revokes one’s own token with CSRF and the confirm box, at once', async () => {
    const s = await scene();
    const mine = await tokenFor(s, s.ada.id, s.stored, 'my-laptop');
    const url = `/account/devices/${mine.id}/revoke`;
    expect((await s.p.mcp('/w/shared-stored/mcp', mine.token, rpc('tools/list'))).status).toBe(200);
    expect((await s.ada.b.fetch(url, { method: 'POST', form: { confirm: 'yes' } })).status).toBe(403);
    expect(
      (await s.ada.b.fetch(url, { method: 'POST', form: { _csrf: await s.csrf(s.ben.b), confirm: 'yes' } }))
        .status,
    ).toBe(403);
    const csrf = await s.csrf(s.ada.b);
    const noConfirm = await s.ada.b.fetch(url, { method: 'POST', form: { _csrf: csrf } });
    expect(flashOf(noConfirm.location)).toBe('confirm_needed');
    expect((await s.p.storage.tokens.get(mine.id))?.revokedAt).toBeUndefined();
    const done = await s.ada.b.fetch(url, { method: 'POST', form: { _csrf: csrf, confirm: 'yes' } });
    expect([done.status, flashOf(done.location)]).toEqual([303, 'revoked']);
    expect((await s.p.storage.tokens.get(mine.id))?.revokedAt).toBeDefined();
    expect((await s.p.mcp('/w/shared-stored/mcp', mine.token, rpc('tools/list'))).status).toBe(401);
    expect(
      (await s.p.storage.audit.list({ limit: 50 })).items.some(
        (a) => a.action === 'token.revoke' && a.outcome === 'ok' && a.userId === s.ada.id,
      ),
    ).toBe(true);
  });

  it('refuses ids of other people’s tokens, admin tokens and junk, changing nothing', async () => {
    const s = await scene();
    const bens = await tokenFor(s, s.ben.id, s.pw, 'ben-phone');
    const owner = await s.p.storage.users.create(
      { name: 'Oona', email: 'oona@example.com', role: 'owner' },
      s.p.clock.now(),
    );
    const adminTok = await s.p.storage.tokens.create(
      {
        kind: 'admin',
        userId: owner.id,
        name: 'cli',
        hash: await hashToken(newToken('admin')),
        expiresAt: s.p.clock.now() + 86_400_000,
      },
      s.p.clock.now(),
    );
    const csrf = await s.csrf(s.ada.b);
    for (const id of [bens.id, adminTok.id, 'tkn_' + 'a'.repeat(26), 'junk', `${bens.id}%2F..`]) {
      const r = await s.ada.b.fetch(`/account/devices/${id}/revoke`, {
        method: 'POST',
        form: { _csrf: csrf, confirm: 'yes' },
      });
      expect(flashOf(r.location), id).toBe('not_found');
    }
    expect((await s.p.storage.tokens.get(bens.id))?.revokedAt).toBeUndefined();
    expect((await s.p.storage.tokens.get(adminTok.id))?.revokedAt).toBeUndefined();
    expect((await s.p.mcp('/w/personal-orders/mcp', bens.token, rpc('tools/list'))).status).not.toBe(401);
    const refused = (await s.p.storage.audit.list({ limit: 50 })).items.filter(
      (a) => a.action === 'token.revoke' && a.outcome === 'refused',
    );
    expect(refused.length).toBeGreaterThanOrEqual(1);
    // refusal rows are throttled: a loop of refused attempts leaves one row a minute, not one per attempt
    expect(refused.length).toBeLessThanOrEqual(1);
    for (let i = 0; i < 5; i++)
      await s.ada.b.fetch(`/account/devices/${bens.id}/revoke`, {
        method: 'POST',
        form: { _csrf: csrf, confirm: 'yes' },
      });
    const after = (await s.p.storage.audit.list({ limit: 100 })).items.filter(
      (a) => a.action === 'token.revoke' && a.outcome === 'refused',
    );
    expect(after).toHaveLength(1);
    s.p.clock.advance(61_000);
    await s.ada.b.fetch(`/account/devices/${bens.id}/revoke`, {
      method: 'POST',
      form: { _csrf: await s.csrf(s.ada.b), confirm: 'yes' },
    });
    expect(
      (await s.p.storage.audit.list({ limit: 100 })).items.filter(
        (a) => a.action === 'token.revoke' && a.outcome === 'refused',
      ),
    ).toHaveLength(2);
  });

  it('pages with a keyset cursor', async () => {
    const s = await scene();
    for (let i = 0; i < 27; i++) await tokenFor(s, s.ada.id, s.stored, `dev-${String(i).padStart(2, '0')}`);
    const first = await s.ada.b.fetch('/account/devices');
    const next = /href="(\/account\/devices\?after=[^"]+)"/.exec(first.text)?.[1];
    expect(next).toBeDefined();
    expect(first.text.match(/\/revoke"/g)).toHaveLength(25);
    const second = await s.ada.b.fetch((next as string).replaceAll('&amp;', '&'));
    expect(second.text.match(/\/revoke"/g)).toHaveLength(2);
  });
});

describe('/account/keys', () => {
  it('shows the person’s personal workspaces and none of another person’s', async () => {
    const s = await scene();
    const r = await s.ada.b.fetch('/account/keys');
    expect(r.text).toContain('Workspace personal-orders');
    expect(r.text).not.toContain('hidden-ws');
    expect(r.text).not.toContain('shared-stored');
    expect(r.text).toContain('none stored');
    expect((await s.ben.b.fetch('/account/keys')).text).toContain('hidden-ws');
  });

  const post = async (
    s: Scene,
    b: Browser,
    w: WorkspaceRecord,
    secret: string,
    extra: Record<string, string> = {},
  ) =>
    b.fetch('/account/keys', {
      method: 'POST',
      form: { _csrf: await s.csrf(b), workspace: w.id, [`secret-${w.id}`]: secret, ...extra },
    });

  it('stores a probed key, sealed, owned by the person; then only that person’s token uses it', async () => {
    const s = await scene();
    const r = await post(s, s.ada.b, s.pw, FAKE_OPERATOR_KEY);
    expect([r.status, flashOf(r.location)]).toEqual([303, 'saved']);
    const grants = (await s.p.storage.grants.list({ userId: s.ada.id, workspaceId: s.pw.id })).items;
    const cred = await s.p.storage.credentials.get(grants[0]?.credentialId ?? '');
    expect(cred).toMatchObject({ userId: s.ada.id, instanceId: s.pw.instanceId, role: 'operator' });
    expect(cred?.validation?.status).toBe('ok');
    expect(JSON.stringify(cred)).not.toContain(FAKE_OPERATOR_KEY);
    const page = (await s.ada.b.fetch('/account/keys?flash=saved')).text;
    expect(page).toContain(cred?.hint ?? 'x');
    expect(page).toContain('accepted by the instance');
    expect(page).not.toContain(FAKE_OPERATOR_KEY);
    expect(
      (await s.p.storage.audit.list({ limit: 50 })).items.some(
        (a) => a.action === 'personal-key.set' && a.userId === s.ada.id && a.outcome === 'ok',
      ),
    ).toBe(true);
    // Ada connects; Ben (same workspace, no key) is unavailable.
    const connect = await s.ada.b.fetch('/account/connect/personal-orders', {
      method: 'POST',
      form: { _csrf: await s.csrf(s.ada.b), name: 'laptop' },
    });
    const token = TOKEN_RE.exec(connect.text)?.[0] ?? '';
    const call = (t: string) =>
      s.p.mcp(
        '/w/personal-orders/mcp',
        t,
        rpc('tools/call', { name: 'get_order', arguments: { order_id: 'ORD-1001-A' } }),
      );
    expect((await call(token)).status).toBe(200);
    const bensToken = newToken('device');
    await s.p.storage.tokens.create(
      {
        kind: 'device',
        userId: s.ben.id,
        workspaceId: s.pw.id,
        name: 'b',
        hash: await hashToken(bensToken),
        expiresAt: s.p.clock.now() + 1e9,
      },
      s.p.clock.now(),
    );
    expect((await call(bensToken)).status).toBe(503);
  });

  it('refuses a key the instance does not accept and one for no workspace of the person; stores nothing', async () => {
    const s = await scene();
    const bad = await post(s, s.ada.b, s.pw, BAD_KEY);
    expect(flashOf(bad.location)).toBe('key_refused');
    // Ada has no grant on hidden-ws: refused as not found, whatever the id.
    const foreign = await post(s, s.ada.b, s.hidden, FAKE_OPERATOR_KEY);
    expect(flashOf(foreign.location)).toBe('not_found');
    // A pass-through or stored workspace holds no personal keys.
    const notPersonal = await post(s, s.ada.b, s.stored, FAKE_OPERATOR_KEY);
    expect(['invalid', 'not_found']).toContain(flashOf(notPersonal.location));
    const junk = await post(s, s.ada.b, { ...s.pw, id: 'wsp_x' }, FAKE_OPERATOR_KEY);
    expect(flashOf(junk.location)).toBe('not_found');
    const short = await post(s, s.ada.b, s.pw, 'short');
    expect(flashOf(short.location)).toBe('invalid');
    expect(await s.p.storage.personalKeys.count(s.ada.id)).toBe(0);
    expect(await s.p.storage.personalKeys.count(s.ben.id)).toBe(0);
    expect((await s.p.everything()).includes(BAD_KEY)).toBe(false);
  });

  it('limits key checks per person before any upstream request, throttles refusal rows, and the field is autocomplete off', async () => {
    const s = await scene();
    const page = await s.ada.b.fetch('/account/keys');
    expect(/<input[^>]*type="password"[^>]*>/.exec(page.text)?.[0]).toContain('autocomplete="off"');
    const calls = () => s.p.fake.requests.length;
    for (let i = 0; i < 10; i++)
      expect(flashOf((await post(s, s.ada.b, s.pw, BAD_KEY)).location)).toBe('key_refused');
    const sent = calls();
    const over = await post(s, s.ada.b, s.pw, FAKE_OPERATOR_KEY);
    expect(flashOf(over.location)).toBe('unavailable');
    expect(calls()).toBe(sent); // refused before the probe
    expect(await s.p.storage.personalKeys.count(s.ada.id)).toBe(0);
    // eleven refusals in the same minute left one audit row
    const rows = (await s.p.storage.audit.list({ limit: 100 })).items.filter(
      (a) => a.action === 'personal-key.set' && a.outcome === 'refused',
    );
    expect(rows).toHaveLength(1);
    // Ben is not affected
    expect(flashOf((await post(s, s.ben.b, s.pw, FAKE_OPERATOR_KEY)).location)).toBe('saved');
  });

  it('needs CSRF and a recent sign-in for storing and for deleting', async () => {
    const s = await scene();
    const form = { workspace: s.pw.id, [`secret-${s.pw.id}`]: FAKE_OPERATOR_KEY };
    expect((await s.ada.b.fetch('/account/keys', { method: 'POST', form })).status).toBe(403);
    s.p.clock.advance(11 * 60_000);
    const csrf = await s.csrf(s.ada.b);
    const stale = await s.ada.b.fetch('/account/keys', { method: 'POST', form: { ...form, _csrf: csrf } });
    expect([stale.status, stale.location]).toEqual([303, '/auth/reauth?return=%2Faccount%2Fkeys']);
    expect(await s.p.storage.personalKeys.count(s.ada.id)).toBe(0);
    await s.ada.b.signIn('oidc', ADA, { reauth: true });
    const fresh = await s.ada.b.fetch('/account/keys', {
      method: 'POST',
      form: { ...form, _csrf: await s.csrf(s.ada.b) },
    });
    expect(flashOf(fresh.location)).toBe('saved');
    s.p.clock.advance(11 * 60_000);
    const del = await s.ada.b.fetch('/account/keys/delete', {
      method: 'POST',
      form: { _csrf: await s.csrf(s.ada.b), workspace: s.pw.id, confirm: 'yes' },
    });
    expect(del.location).toBe('/auth/reauth?return=%2Faccount%2Fkeys');
    expect(await s.p.storage.personalKeys.count(s.ada.id)).toBe(1);
  });

  it('replaces and deletes one’s own key, with confirmation; another person’s key is out of reach', async () => {
    const s = await scene();
    await post(s, s.ada.b, s.pw, FAKE_OPERATOR_KEY);
    await post(s, s.ben.b, s.pw, FAKE_OPERATOR_KEY);
    const first =
      (await s.p.storage.grants.list({ userId: s.ada.id, workspaceId: s.pw.id })).items[0]?.credentialId ??
      '';
    const bens =
      (await s.p.storage.grants.list({ userId: s.ben.id, workspaceId: s.pw.id })).items[0]?.credentialId ??
      '';
    expect(first).not.toBe(bens);
    expect(flashOf((await post(s, s.ada.b, s.pw, FAKE_OPERATOR_KEY)).location)).toBe('saved');
    expect(await s.p.storage.credentials.get(first)).toBeUndefined();
    expect(await s.p.storage.personalKeys.count(s.ada.id)).toBe(1);
    const csrf = await s.csrf(s.ada.b);
    const del = (form: Record<string, string>) =>
      s.ada.b.fetch('/account/keys/delete', { method: 'POST', form: { _csrf: csrf, ...form } });
    expect(flashOf((await del({ workspace: s.pw.id })).location)).toBe('confirm_needed');
    expect(await s.p.storage.personalKeys.count(s.ada.id)).toBe(1);
    // Ada names Ben's workspace id: she has a grant there? No: hidden-ws is Ben's only. And on the shared one she has her own.
    expect(flashOf((await del({ workspace: s.hidden.id, confirm: 'yes' })).location)).toBe('not_found');
    expect(await s.p.storage.credentials.get(bens)).toBeDefined();
    expect(flashOf((await del({ workspace: s.pw.id, confirm: 'yes' })).location)).toBe('deleted');
    expect(await s.p.storage.personalKeys.count(s.ada.id)).toBe(0);
    expect(await s.p.storage.credentials.get(bens)).toBeDefined(); // Ben's key stays
    expect(flashOf((await del({ workspace: s.pw.id, confirm: 'yes' })).location)).toBe('not_found');
  });

  it('a key never appears in any page, audit row or log line', async () => {
    const s = await scene();
    await post(s, s.ada.b, s.pw, FAKE_OPERATOR_KEY);
    await post(s, s.ada.b, s.pw, BAD_KEY);
    await s.ada.b.fetch('/account/keys');
    await s.ada.b.fetch('/account');
    const all = await s.p.everything();
    expect(all).not.toContain(FAKE_OPERATOR_KEY);
    expect(all).not.toContain(BAD_KEY);
  });
});

describe('/account/sessions', () => {
  it('lists the person’s own sessions only and signs out the others on request', async () => {
    const s = await scene();
    const second = s.p.browser();
    await second.signIn('oidc', ADA);
    const page = await s.ada.b.fetch('/account/sessions');
    expect(page.text.match(/this one/g)).toHaveLength(1);
    expect(page.text.match(/<tr>/g)).toHaveLength(3); // header + two sessions, none of Ben's
    const csrf = await s.csrf(s.ada.b);
    expect(
      (await s.ada.b.fetch('/account/sessions/end-others', { method: 'POST', form: { confirm: 'yes' } }))
        .status,
    ).toBe(403);
    expect(
      flashOf(
        (await s.ada.b.fetch('/account/sessions/end-others', { method: 'POST', form: { _csrf: csrf } }))
          .location,
      ),
    ).toBe('confirm_needed');
    expect(await s.p.storage.sessions.countForUser(s.ada.id)).toBe(2);
    const done = await s.ada.b.fetch('/account/sessions/end-others', {
      method: 'POST',
      form: { _csrf: csrf, confirm: 'yes' },
    });
    expect(flashOf(done.location)).toBe('own_sessions_ended');
    expect(await s.p.storage.sessions.countForUser(s.ada.id)).toBe(1);
    expect((await second.fetch('/account')).status).toBe(303);
    expect((await s.ada.b.fetch('/account')).status).toBe(200);
    expect(await s.p.storage.sessions.countForUser(s.ben.id)).toBe(1); // Ben untouched
    expect(
      (await s.p.storage.audit.list({ limit: 50 })).items.some(
        (a) => a.action === 'session.revoke' && a.userId === s.ada.id,
      ),
    ).toBe(true);
  });
});

describe('roles', () => {
  it('members get the account area and a 403 on /admin; the account area has no admin links', async () => {
    const s = await scene();
    expect((await s.ada.b.fetch('/admin')).status).toBe(403);
    expect((await s.ada.b.fetch('/account')).text).not.toContain('/admin/');
  });
});
