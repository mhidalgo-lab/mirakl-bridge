// SPDX-License-Identifier: Apache-2.0
// Review and audit fixes of the admin API: atomic caps and guards, compare-and-set on secrets, erasure, owner-only
// data switches, admin authentication failures, and what the audit log records.
import { credentialAad, seal, unseal } from '@mirakl-bridge/auth';
import type { FetchLike } from '@mirakl-bridge/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { FAKE_OPERATOR_KEY } from '../../core/test/harness/index.ts';
import { purgeAudit } from '../src/index.ts';
import { type Harness, INSTANCE, mkAdmin, mkUser, setup, T0 } from './admin-harness.ts';

let h: Harness;
let duringProbe: (() => Promise<void>) | undefined;
beforeEach(async () => {
  duringProbe = undefined;
  const wrapped: FetchLike = async (url, init) => {
    const hook = duringProbe;
    duringProbe = undefined;
    await hook?.();
    return h.fake.current.fetch(url, init);
  };
  h = await setup({ deps: { fetch: wrapped } });
});

const o = (method: string, path: string, body?: unknown) => h.call(h.ownerToken, method, path, body);

async function credential() {
  const instance = (await o('POST', '/instances', INSTANCE)).json;
  const made = await o('POST', '/credentials', {
    instanceId: instance.id,
    name: 'op',
    role: 'operator',
    authKind: 'bearer',
    secret: FAKE_OPERATOR_KEY,
  });
  expect(made.status).toBe(201);
  return { instance, id: made.json.id as string };
}

async function workspace(over: Record<string, unknown> = {}) {
  const c = await credential();
  const r = await o('POST', '/workspaces', {
    slug: 'ops',
    name: 'Ops',
    instanceId: c.instance.id,
    credentialId: c.id,
    groups: ['core', 'orders'],
    ...over,
  });
  return { ...c, ws: r.json, status: r.status };
}

describe('validate never reverts a replaced secret', () => {
  it('answers 409 and keeps the newer secret and its validation', async () => {
    const { id } = await credential();
    const before = await h.storage.credentials.get(id);
    if (before === undefined) throw new Error('missing');
    const newer = await seal(h.deps.keyring, 'replacement-secret-0001', credentialAad(before));
    duringProbe = async () => {
      // A PUT /secret lands while the validate probe is in flight.
      await h.storage.credentials.updateSealed(id, newer, { hint: 'new1' });
    };
    const r = await o('POST', `/credentials/${id}/validate`);
    expect(r.status).toBe(409);
    const after = await h.storage.credentials.get(id);
    expect(after?.sealed).toEqual(newer);
    expect(after?.hint).toBe('new1');
    expect(after?.validation).toEqual(before.validation);
    const refused = (await h.storage.audit.list({})).items.filter((a) => a.action === 'credential.validate');
    expect(refused.every((a) => a.outcome === 'refused')).toBe(true);
  });

  it('writes only the validation when nothing changed', async () => {
    const { id } = await credential();
    const before = await h.storage.credentials.get(id);
    h.clock.t += 1000;
    expect((await o('POST', `/credentials/${id}/validate`)).status).toBe(200);
    const after = await h.storage.credentials.get(id);
    expect(after?.sealed).toEqual(before?.sealed);
    expect(after?.validation?.checkedAt).toBe(h.clock.t);
  });
});

describe('a sealed secret is bound to its instance and role', () => {
  it('stops opening when the credential row is repointed at another instance', async () => {
    const { id } = await credential();
    const other = (await o('POST', '/instances', { name: 'second', apiBase: 'https://second.mirakl.net' }))
      .json;
    const rec = await h.storage.credentials.get(id);
    expect(rec?.instanceId).not.toBe(other.id);
    // Same ciphertext, other instance id in the associated data: the API cannot open it.
    await expect(
      unseal(
        h.deps.keyring,
        rec?.sealed as never,
        credentialAad({ ...(rec as NonNullable<typeof rec>), instanceId: other.id }),
      ),
    ).rejects.toMatchObject({ code: 'wrong-key' });
  });
});

describe('token caps are atomic', () => {
  it('twelve admin tokens at once leave exactly ten live, device tokens counted apart', async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        o('POST', '/tokens', { kind: 'admin', userId: h.owner.id, name: `t${i}` }),
      ),
    );
    // The bootstrap token is the first of the ten.
    expect(results.filter((r) => r.status === 201)).toHaveLength(9);
    expect(results.filter((r) => r.status === 409)).toHaveLength(3);
    expect(await h.storage.tokens.countLive(h.owner.id, 'admin', T0)).toBe(10);
    const refusals = (await h.storage.audit.list({})).items.filter(
      (a) => a.action === 'token.create' && a.outcome === 'refused',
    );
    expect(refusals).toHaveLength(3);
  });
});

describe('the last owner is protected atomically', () => {
  it('two owners demoting each other at once: one wins, one is refused', async () => {
    const second = await mkUser(h, 'Sol', 'owner');
    const tok = await o('POST', '/tokens', { kind: 'admin', userId: second.id, name: 'sol' });
    const [a, b] = await Promise.all([
      h.call(h.ownerToken, 'PATCH', `/users/${second.id}`, { role: 'admin' }),
      h.call(tok.json.token, 'PATCH', `/users/${h.owner.id}`, { role: 'admin' }),
    ]);
    // The loser is refused either as no longer an owner (403) or by the guard in the statement (409); the
    // statement-level race is covered by the storage contract test.
    expect([a.status, b.status].filter((x) => x === 200)).toHaveLength(1);
    expect([a.status, b.status].filter((x) => x === 409 || x === 403)).toHaveLength(1);
    expect(await h.storage.users.count('owner')).toBe(1);
  });
});

describe('POST /users/:id/erase', () => {
  it('owner only, audited, blanks the person, revokes tokens, removes grants', async () => {
    const w = await workspace();
    const mia = await mkUser(h, 'Mia');
    await o('POST', '/grants', { workspaceId: w.ws.id, userId: mia.id, groups: ['core'] });
    const tok = await o('POST', '/tokens', { userId: mia.id, workspaceId: w.ws.id, name: 'laptop' });
    const admin = await mkAdmin(h);
    const denied = await h.call(admin.token, 'POST', `/users/${mia.id}/erase`);
    expect(denied.status).toBe(403);
    expect(denied.json.error.code).toBe('MB_FORBIDDEN');
    h.clock.t += 5000;
    const r = await o('POST', `/users/${mia.id}/erase`);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      id: mia.id,
      name: '(erased)',
      email: `erased-${mia.id}@invalid`,
      disabledAt: h.clock.t,
    });
    expect((await h.storage.tokens.get(tok.json.id))?.revokedAt).toBe(h.clock.t);
    expect((await h.storage.grants.list({ userId: mia.id })).items).toHaveLength(0);
    const rows = (await h.storage.audit.list({})).items.filter((a) => a.action === 'user.erase');
    expect(rows.map((a) => a.outcome).sort()).toEqual(['ok', 'refused']);
    expect(rows.find((a) => a.outcome === 'ok')).toMatchObject({ targetId: mia.id, userId: h.owner.id });
    expect(await h.dump()).not.toContain('mia@harbor-lane.example');
    expect((await o('POST', '/users/usr_aaaaaaaaaaaaaaaaaaaaaaaaaa/erase')).status).toBe(404);
  });

  it('refuses to erase the last enabled owner', async () => {
    const r = await o('POST', `/users/${h.owner.id}/erase`);
    expect(r.status).toBe(409);
    expect((await h.storage.users.get(h.owner.id))?.name).not.toBe('(erased)');
  });
});

describe('customer data and accounting switches are owner-only to turn on', () => {
  it('workspaces: an admin cannot turn them on, may turn them off and edit the rest', async () => {
    const admin = await mkAdmin(h);
    const c = await credential();
    const body = {
      slug: 'ops',
      name: 'Ops',
      instanceId: c.instance.id,
      credentialId: c.id,
      groups: ['core'],
    };
    for (const sw of ['customerData', 'accounting']) {
      const r = await h.call(admin.token, 'POST', '/workspaces', { ...body, [sw]: true });
      expect(r.status).toBe(403);
      expect(r.json.error.code).toBe('MB_FORBIDDEN');
      expect(r.json.error.hint).toMatch(/owner/i);
    }
    const made = await h.call(admin.token, 'POST', '/workspaces', body);
    expect(made.status).toBe(201);
    const id = made.json.id;
    expect((await h.call(admin.token, 'PATCH', `/workspaces/${id}`, { customerData: true })).status).toBe(
      403,
    );
    expect((await h.call(admin.token, 'PATCH', `/workspaces/${id}`, { name: 'Renamed' })).status).toBe(200);
    expect((await h.call(admin.token, 'PATCH', `/workspaces/${id}`, { customerData: false })).status).toBe(
      200,
    );
    expect((await o('PATCH', `/workspaces/${id}`, { customerData: true, accounting: true })).status).toBe(
      200,
    );
    // already on: repeating it is not "turning on", and turning off stays open to admins
    expect((await h.call(admin.token, 'PATCH', `/workspaces/${id}`, { customerData: true })).status).toBe(
      200,
    );
    expect((await h.call(admin.token, 'PATCH', `/workspaces/${id}`, { accounting: false })).status).toBe(200);
    const refused = (await h.storage.audit.list({})).items.filter(
      (a) => a.action === 'workspace.create' && a.outcome === 'refused',
    );
    expect(refused).toHaveLength(2);
  });

  it('grants: same rule', async () => {
    const admin = await mkAdmin(h);
    const w = await workspace();
    const mia = await mkUser(h, 'Mia');
    const body = { workspaceId: w.ws.id, userId: mia.id, groups: ['core'] };
    expect((await h.call(admin.token, 'POST', '/grants', { ...body, accounting: true })).status).toBe(403);
    const made = await h.call(admin.token, 'POST', '/grants', body);
    expect(made.status).toBe(201);
    const path = `/grants/${made.json.id}`;
    expect((await h.call(admin.token, 'PATCH', path, { customerData: true })).status).toBe(403);
    expect((await h.call(admin.token, 'PATCH', path, { groups: ['core', 'orders'] })).status).toBe(200);
    expect((await o('PATCH', path, { customerData: true })).status).toBe(200);
    expect((await h.call(admin.token, 'PATCH', path, { customerData: false })).status).toBe(200);
    const refused = (await h.storage.audit.list({})).items.filter(
      (a) => a.action === 'grant.update' && a.outcome === 'refused',
    );
    expect(refused).toHaveLength(1);
  });
});

describe('admin authentication failures', () => {
  async function withAddress(address: string | undefined, perMinute = 3) {
    h = await setup({
      config: {
        rateLimits: {
          perUserPerMinute: 600,
          perDevicePerMinute: 600,
          perAdminPerMinute: 600,
          authFailuresPerMinute: perMinute,
        },
      },
      deps: { clientAddress: () => address },
    });
  }
  const bad = 'mba_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

  it('blocks an address that keeps failing, with Retry-After, and writes one audit row a minute', async () => {
    await withAddress('203.0.113.7');
    for (let i = 0; i < 4; i++) expect((await h.call(bad, 'GET', '/me')).status).toBe(401);
    const blocked = await h.call(h.ownerToken, 'GET', '/me'); // even a good token waits
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    const rows = (await h.storage.audit.list({})).items.filter((a) => a.action === 'admin.token.refused');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'auth', outcome: 'refused', errorCode: 'MB_UNAUTHENTICATED' });
    expect(JSON.stringify(rows)).not.toContain(bad);
    expect(await h.dump()).not.toContain(bad);
    h.clock.t += 61_000;
    expect((await h.call(h.ownerToken, 'GET', '/me')).status).toBe(200);
    expect((await h.call(bad, 'GET', '/me')).status).toBe(401);
    expect(
      (await h.storage.audit.list({})).items.filter((a) => a.action === 'admin.token.refused'),
    ).toHaveLength(2);
  });

  it('counts an IPv6 client by its /64, so changing address inside it does not reset the count', async () => {
    let n = 0;
    h = await setup({
      config: {
        rateLimits: {
          perUserPerMinute: 600,
          perDevicePerMinute: 600,
          perAdminPerMinute: 600,
          authFailuresPerMinute: 3,
        },
      },
      deps: { clientAddress: () => `2001:db8:1:2::${(++n).toString(16)}` },
    });
    for (let i = 0; i < 4; i++) expect((await h.call(bad, 'GET', '/me')).status).toBe(401);
    expect((await h.call(h.ownerToken, 'GET', '/me')).status).toBe(429);
  });

  it('keeps the limit for a private address the host gives, one by one, and never blocks loopback', async () => {
    let address = '10.0.0.7';
    h = await setup({
      config: {
        rateLimits: {
          perUserPerMinute: 600,
          perDevicePerMinute: 600,
          perAdminPerMinute: 600,
          authFailuresPerMinute: 3,
        },
      },
      deps: { clientAddress: () => address },
    });
    for (let i = 0; i < 4; i++) expect((await h.call(bad, 'GET', '/me')).status).toBe(401);
    expect((await h.call(h.ownerToken, 'GET', '/me')).status).toBe(429);
    address = '10.0.0.8';
    expect((await h.call(h.ownerToken, 'GET', '/me')).status).toBe(200);
    for (const local of ['127.0.0.1', '0:0:0:0:0:0:0:1', '::1']) {
      address = local;
      for (let i = 0; i < 6; i++) expect((await h.call(bad, 'GET', '/me')).status).toBe(401);
    }
  });

  it('logs who made a successful read', async () => {
    await withAddress(undefined);
    expect((await h.call(h.ownerToken, 'GET', '/me')).status).toBe(200);
    const line = h.logs.map((l) => JSON.parse(l)).find((l) => l.msg === 'admin request');
    expect(line.userId).toMatch(/^usr_/);
    expect(line.authId).toBe((await h.call(h.ownerToken, 'GET', '/me')).json.token.id);
    expect(JSON.stringify(h.logs)).not.toContain(h.ownerToken);
  });

  it('without a client address it never blocks, and still throttles the audit rows', async () => {
    await withAddress(undefined);
    for (let i = 0; i < 8; i++) expect((await h.call(bad, 'GET', '/me')).status).toBe(401);
    expect((await h.call(h.ownerToken, 'GET', '/me')).status).toBe(200);
    expect(
      (await h.storage.audit.list({})).items.filter((a) => a.action === 'admin.token.refused'),
    ).toHaveLength(1);
  });
});

describe('audit rows of creates carry the workspace', () => {
  it('GET /audit?workspace= finds workspace.create', async () => {
    const w = await workspace();
    const r = await o('GET', `/audit?workspace=${w.ws.id}`);
    expect(r.json.items.map((a: { action: string }) => a.action)).toContain('workspace.create');
  });
});

describe('purgeAudit also removes expired limit rows', () => {
  it('keeps live windows and back-offs', async () => {
    const { storage } = h;
    await storage.limits.hit('old', 5, 1000, T0);
    await storage.limits.hit('live', 5, 3_600_000, T0);
    await storage.limits.setBackoff('b-old', T0 + 10);
    await storage.limits.setBackoff('b-live', T0 + 3_000_000);
    await purgeAudit(storage, 90, T0 + 5000, 1);
    expect(await storage.limits.backoffUntil('b-old', T0)).toBeUndefined();
    expect(await storage.limits.backoffUntil('b-live', T0 + 5000)).toBe(T0 + 3_000_000);
    expect(await storage.limits.hit('live', 5, 3_600_000, T0 + 5000)).toMatchObject({ count: 2 });
    expect(await storage.limits.hit('old', 5, 1000, T0 + 5000)).toMatchObject({ count: 1 }); // purged: a fresh window
  });
});
