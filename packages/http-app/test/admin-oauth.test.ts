// SPDX-License-Identifier: Apache-2.0
// Connected apps through the admin API (ADR-0023, P5-07): list, disable, enable, the owner's DCR switch, the audit rows
// and the rule that a secret hash never leaves the server.
import type { WorkspaceRecord } from '@mirakl-bridge/storage';
import { beforeEach, describe, expect, it } from 'vitest';
import { refusalCounts } from '../src/admin/oauth.ts';
import { makeOpContext } from '../src/admin/ops.ts';
import { DCR_SETTING_KEY } from '../src/oauth/settings.ts';
import { type Harness, mkAdmin, mkUser, setup, T0 } from './admin-harness.ts';
import { cimdClient, dcrClient, oauthDevice } from './oauth-fixtures.ts';

let h: Harness;
let ws: WorkspaceRecord;

beforeEach(async () => {
  h = await setup({ config: { oauth: { enabled: true, clientHosts: ['*.harbor-notes.example'] } } });
  const instance = await h.storage.instances.create(
    { name: 'harbor', apiBase: 'https://harbor-lane.mirakl.net' },
    T0,
  );
  ws = await h.storage.workspaces.create(
    {
      slug: 'east',
      name: 'East',
      mode: 'pass-through',
      instanceId: instance.id,
      role: 'operator',
      groups: ['core'],
      customerData: false,
      accounting: false,
    },
    T0,
  );
});

const audit = async (action: string) =>
  (await h.storage.audit.list({ limit: 100 })).items.filter((r) => r.action === action);

async function member() {
  const user = await mkUser(h, 'Cal');
  await h.storage.grants.create(
    { workspaceId: ws.id, userId: user.id, groups: ['core'], customerData: false, accounting: false },
    T0,
  );
  return user;
}

describe('GET /oauth/clients', () => {
  it('lists clients newest first with live devices, hosts and no secret hash', async () => {
    const cal = await member();
    const a = await cimdClient(h.storage, T0);
    h.clock.t = T0 + 1000;
    const b = await dcrClient(h.storage, h.clock.t);
    await oauthDevice(h.storage, T0, cal.id, ws.id, a);
    const r = await h.call(h.ownerToken, 'GET', '/oauth/clients');
    expect(r.status).toBe(200);
    expect(r.json.items.map((c: { id: string }) => c.id)).toEqual([b.id, a.id]);
    const first = r.json.items.find((c: { id: string }) => c.id === a.id);
    expect(first).toMatchObject({ kind: 'cimd', verifiedHost: 'app.harbor-notes.example', liveDevices: 1 });
    expect(r.text).not.toContain('secretHash');
    expect(r.text).not.toContain('ab'.repeat(32));
  });

  it('pages with a keyset cursor', async () => {
    for (let i = 0; i < 3; i++) await dcrClient(h.storage, T0 + i);
    const one = await h.call(h.ownerToken, 'GET', '/oauth/clients?limit=2');
    expect(one.json.items).toHaveLength(2);
    expect(one.json.next).toBeTruthy();
    const two = await h.call(h.ownerToken, 'GET', `/oauth/clients?limit=2&after=${one.json.next}`);
    expect(two.json.items).toHaveLength(1);
    expect(two.json.next).toBeUndefined();
  });

  it('is for admin tokens only: no token, a malformed query and a device token are refused', async () => {
    expect((await h.call(undefined, 'GET', '/oauth/clients')).status).toBe(401);
    expect((await h.call(h.ownerToken, 'GET', '/oauth/clients?limit=0')).status).toBe(400);
    expect((await h.call(h.ownerToken, 'GET', '/oauth/clients?bogus=1')).status).toBe(400);
  });
});

describe('disable and enable', () => {
  it('disables a client, revokes its devices at once and writes one audit row; an admin may do it', async () => {
    const cal = await member();
    const client = await cimdClient(h.storage, T0);
    const { device, accessHash } = await oauthDevice(h.storage, T0, cal.id, ws.id, client);
    expect(await h.storage.oauth.access(accessHash, ws.slug, T0)).toBeDefined();
    const ben = await mkAdmin(h);
    const r = await h.call(ben.token, 'POST', `/oauth/clients/${client.id}/disable`);
    expect(r.status).toBe(200);
    expect(r.json.disabledAt).toBeTypeOf('number');
    expect(r.text).not.toContain('secretHash');
    expect(await h.storage.oauth.access(accessHash, ws.slug, T0)).toBeUndefined();
    expect((await h.storage.tokens.get(device.id))?.revokedAt).toBeDefined();
    const rows = await audit('oauth.client.disable');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: 'ok', kind: 'admin', targetId: client.id, userId: ben.user.id });
    // the client's live devices read zero now
    const list = await h.call(h.ownerToken, 'GET', '/oauth/clients');
    expect(list.json.items[0].liveDevices).toBe(0);
  });

  it('enables it again; a repeat is a conflict, an unknown or malformed id is 404, all with refused rows', async () => {
    const client = await dcrClient(h.storage, T0);
    expect((await h.call(h.ownerToken, 'POST', `/oauth/clients/${client.id}/enable`)).status).toBe(409);
    expect((await h.call(h.ownerToken, 'POST', `/oauth/clients/${client.id}/disable`)).status).toBe(200);
    expect((await h.call(h.ownerToken, 'POST', `/oauth/clients/${client.id}/disable`)).status).toBe(409);
    const on = await h.call(h.ownerToken, 'POST', `/oauth/clients/${client.id}/enable`);
    expect(on.status).toBe(200);
    expect(on.json.disabledAt).toBeUndefined();
    expect(await audit('oauth.client.enable')).toHaveLength(2);
    expect((await audit('oauth.client.enable')).filter((r) => r.outcome === 'ok')).toHaveLength(1);
    expect(
      (await h.call(h.ownerToken, 'POST', '/oauth/clients/ocl_aaaaaaaaaaaaaaaaaaaaaaaaaa/disable')).status,
    ).toBe(404);
    expect((await h.call(h.ownerToken, 'POST', '/oauth/clients/not-an-id/disable')).status).toBe(404);
  });
});

describe('settings and the DCR switch', () => {
  it('reads the switch, whether OAuth is served and the host allow-list', async () => {
    const r = await h.call(h.ownerToken, 'GET', '/oauth/settings');
    expect(r.json).toEqual({ dcr: false, served: false, clientHosts: ['*.harbor-notes.example'] });
  });

  it('lets an owner switch DCR on and off, with an audit row each time', async () => {
    const on = await h.call(h.ownerToken, 'PUT', '/oauth/settings', { dcr: true });
    expect(on.status).toBe(200);
    expect(on.json.dcr).toBe(true);
    expect(await h.storage.settings.get(DCR_SETTING_KEY)).toBe('on');
    await h.call(h.ownerToken, 'PUT', '/oauth/settings', { dcr: false });
    expect(await h.storage.settings.get(DCR_SETTING_KEY)).toBe('off');
    const rows = await audit('oauth.dcr.set');
    expect(rows.map((r) => r.outcome)).toEqual(['ok', 'ok']);
    expect(rows[0]).toMatchObject({ kind: 'admin', userId: h.owner.id });
  });

  it('refuses an admin with 403, leaves the setting alone and writes a refused row', async () => {
    const ben = await mkAdmin(h);
    const r = await h.call(ben.token, 'PUT', '/oauth/settings', { dcr: true });
    expect(r.status).toBe(403);
    expect(await h.storage.settings.get(DCR_SETTING_KEY)).toBeUndefined();
    expect(await audit('oauth.dcr.set')).toMatchObject([
      { outcome: 'refused', userId: ben.user.id, errorCode: expect.any(String) },
    ]);
    // an admin may still read it
    expect((await h.call(ben.token, 'GET', '/oauth/settings')).status).toBe(200);
  });

  it('validates the body', async () => {
    for (const body of [{}, { dcr: 'on' }, { dcr: true, extra: 1 }]) {
      expect((await h.call(h.ownerToken, 'PUT', '/oauth/settings', body)).status).toBe(400);
    }
    expect(await h.storage.settings.get(DCR_SETTING_KEY)).toBeUndefined();
  });
});

describe('members and tokens', () => {
  it('a device token cannot reach any route', async () => {
    const cal = await member();
    const made = await h.call(h.ownerToken, 'POST', '/tokens', {
      kind: 'device',
      userId: cal.id,
      workspaceId: ws.id,
      name: 'laptop',
    });
    expect(made.status).toBe(201);
    for (const [m, p] of [
      ['GET', '/oauth/clients'],
      ['GET', '/oauth/settings'],
      ['PUT', '/oauth/settings'],
      ['POST', '/oauth/clients/ocl_aaaaaaaaaaaaaaaaaaaaaaaaaa/disable'],
    ] as const)
      expect((await h.call(made.json.token, m, p, m === 'PUT' ? { dcr: true } : undefined)).status).toBe(401);
  });

  it('exposes the client of an OAuth device in the token list', async () => {
    const cal = await member();
    const client = await cimdClient(h.storage, T0);
    const { device } = await oauthDevice(h.storage, T0, cal.id, ws.id, client);
    const r = await h.call(h.ownerToken, 'GET', `/tokens/${device.id}`);
    expect(r.json.oauthClientId).toBe(client.id);
    expect(r.text).not.toContain('"hash"');
  });
});

describe('refusal counts', () => {
  it('counts the last day of oauth.refused and oauth.replay rows by code, newest day only', async () => {
    const row = (action: string, errorCode: string, at: number) =>
      h.storage.audit.append({ at, kind: 'auth', action, outcome: 'refused', errorCode, requestId: 'req_x' });
    h.clock.t = T0 + 3 * 86_400_000;
    const now = h.clock.t;
    await row('oauth.refused', 'invalid_grant', now - 1000);
    await row('oauth.refused', 'invalid_grant', now - 2000);
    await row('oauth.refused', 'invalid_client', now - 3000);
    await row('oauth.replay', 'invalid_grant', now - 4000);
    await row('oauth.refused', 'invalid_grant', now - 2 * 86_400_000); // too old
    await row('token.refused', 'MB_UNAUTHENTICATED', now - 1000); // not an OAuth refusal
    const ctx = makeOpContext({
      deps: h.deps,
      services: h.services,
      user: h.owner,
      now,
      requestId: 'req_y',
    });
    expect(await refusalCounts(ctx)).toEqual({
      items: [
        { action: 'oauth.refused', errorCode: 'invalid_grant', count: 2 },
        { action: 'oauth.refused', errorCode: 'invalid_client', count: 1 },
        { action: 'oauth.replay', errorCode: 'invalid_grant', count: 1 },
      ],
      capped: false,
    });
  });
});

describe('no secret anywhere', () => {
  it('never shows a secret hash in a response, the audit rows or the log', async () => {
    const c = await dcrClient(h.storage, T0);
    await h.call(h.ownerToken, 'GET', '/oauth/clients');
    await h.call(h.ownerToken, 'POST', `/oauth/clients/${c.id}/disable`);
    await h.call(h.ownerToken, 'POST', `/oauth/clients/${c.id}/enable`);
    const all = [...h.seen, ...h.logs, await h.dump()].join('\n');
    expect(all).not.toContain('ab'.repeat(32));
    expect(all).not.toContain('secretHash');
  });
});
