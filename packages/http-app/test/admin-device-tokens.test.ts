// SPDX-License-Identifier: Apache-2.0
// Device tokens through the admin API (ADR-0022, amended during P4-09): for someone else they are owner-only, nobody
// makes one for another person on a personal workspace, admins make their own. The CLI and the panel call the same
// operation, so these rules hold for them too. Also: the creation limit, label hygiene, demotion and the purge.
import { hashToken, newToken } from '@mirakl-bridge/auth';
import type { WorkspaceRecord } from '@mirakl-bridge/storage';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEVICE_TOKENS_PER_HOUR } from '../src/admin/tokens.ts';
import { purgeAudit } from '../src/audit.ts';
import { type Harness, mkAdmin, mkUser, setup, T0 } from './admin-harness.ts';

const DAY = 86_400_000;
let h: Harness;
let shared: WorkspaceRecord;
let personal: WorkspaceRecord;

beforeEach(async () => {
  h = await setup();
  const instance = await h.storage.instances.create(
    { name: 'harbor', apiBase: 'https://harbor-lane.mirakl.net' },
    T0,
  );
  const base = {
    instanceId: instance.id,
    role: 'operator' as const,
    groups: ['core' as const],
    customerData: false,
    accounting: false,
  };
  const credential = await h.storage.credentials
    .create(
      {
        id: 'crd_aaaaaaaaaaaaaaaaaaaaaaaaaa',
        instanceId: instance.id,
        name: 'op',
        role: 'operator',
        authKind: 'bearer',
        sealed: { v: 1, wrapped: 'x', kv: 1, iv: 'x', ct: 'x' } as never,
        hint: '1234',
      },
      T0,
    )
    .catch(() => undefined);
  shared = await h.storage.workspaces.create(
    {
      slug: 'east',
      name: 'East',
      mode: credential === undefined ? 'pass-through' : 'stored',
      ...base,
      ...(credential === undefined ? {} : { credentialId: credential.id }),
    } as never,
    T0,
  );
  personal = await h.storage.workspaces.create({ slug: 'mine', name: 'Mine', mode: 'personal', ...base }, T0);
});

const grant = (userId: string, ws: WorkspaceRecord) =>
  h.storage.grants.create(
    { workspaceId: ws.id, userId, groups: ['core'], customerData: false, accounting: false },
    T0,
  );
const create = (token: string, userId: string, ws: WorkspaceRecord, name = 'laptop') =>
  h.call(token, 'POST', '/tokens', { kind: 'device', userId, workspaceId: ws.id, name });
const refusals = async () =>
  (await h.storage.audit.list({ limit: 100 })).items.filter(
    (a) => a.action === 'token.create' && a.outcome === 'refused',
  );
const deviceTokens = async (userId: string) =>
  (await h.storage.tokens.list({ userId, kind: 'device', limit: 100 })).items;

describe('who makes a device token for whom', () => {
  it('an admin makes their own, on a shared or a personal workspace', async () => {
    const admin = await mkAdmin(h);
    await grant(admin.user.id, shared);
    await grant(admin.user.id, personal);
    expect((await create(admin.token, admin.user.id, shared)).status).toBe(201);
    expect((await create(admin.token, admin.user.id, personal)).status).toBe(201);
  });

  it('an admin cannot make one for someone else: refused, a refused row, nothing created', async () => {
    const admin = await mkAdmin(h);
    const cal = await mkUser(h, 'Cal');
    await grant(cal.id, shared);
    await grant(cal.id, personal);
    for (const ws of [shared, personal]) {
      const r = await create(admin.token, cal.id, ws);
      expect(r.status).toBe(403);
      expect(r.json.error.code).toBe('MB_FORBIDDEN');
      expect(r.json.error.message).toMatch(/Only an owner/);
    }
    expect(await deviceTokens(cal.id)).toHaveLength(0);
    expect(await refusals()).toHaveLength(2);
    expect((await refusals())[0]).toMatchObject({ userId: admin.user.id, outcome: 'refused' });
  });

  it('an owner makes one for someone else on a shared workspace, and for themself anywhere', async () => {
    const cal = await mkUser(h, 'Cal');
    await grant(cal.id, shared);
    const r = await create(h.ownerToken, cal.id, shared);
    expect(r.status).toBe(201);
    expect(r.json.token).toMatch(/^mbd_/);
    expect(await deviceTokens(cal.id)).toHaveLength(1);
    await grant(h.owner.id, personal);
    expect((await create(h.ownerToken, h.owner.id, personal)).status).toBe(201);
  });

  it('nobody, owners included, makes one for another person on a personal workspace', async () => {
    const cal = await mkUser(h, 'Cal');
    await grant(cal.id, personal);
    const r = await create(h.ownerToken, cal.id, personal);
    expect(r.status).toBe(403);
    expect(r.json.error.message).toMatch(/personal workspace/);
    expect(await deviceTokens(cal.id)).toHaveLength(0);
    expect(await refusals()).toHaveLength(1);
    // an admin token for another admin stays owner-only too (unchanged)
    const admin = await mkAdmin(h);
    expect(
      (await h.call(admin.token, 'POST', '/tokens', { kind: 'admin', userId: h.owner.id, name: 'n' })).status,
    ).toBe(403);
  });

  it('a member holds no admin token and cannot reach the API at all', async () => {
    const cal = await mkUser(h, 'Cal');
    await grant(cal.id, shared);
    const text = newToken('admin');
    await h.storage.tokens.create(
      { kind: 'admin', userId: cal.id, name: 'x', hash: await hashToken(text), expiresAt: T0 + DAY },
      T0,
    );
    expect((await create(text, cal.id, shared)).status).toBe(401);
    expect(await deviceTokens(cal.id)).toHaveLength(0);
  });
});

describe('limits and hygiene', () => {
  it('refuses a label with control or format characters (bidi, zero-width), and accepts a plain one', async () => {
    const admin = await mkAdmin(h);
    await grant(admin.user.id, shared);
    for (const name of ['evil‮txt', 'zero​width', 'bell\u0007']) {
      const r = await create(admin.token, admin.user.id, shared, name);
      expect([400, 422], JSON.stringify(name)).toContain(r.status);
    }
    expect(await deviceTokens(admin.user.id)).toHaveLength(0);
    expect((await create(admin.token, admin.user.id, shared, 'work laptop')).status).toBe(201);
  });

  it(`allows ${DEVICE_TOKENS_PER_HOUR} device tokens per person per hour, even when each is revoked at once`, async () => {
    await grant(h.owner.id, shared);
    for (let i = 0; i < DEVICE_TOKENS_PER_HOUR; i++) {
      const r = await create(h.ownerToken, h.owner.id, shared);
      expect(r.status, `token ${i}`).toBe(201);
      await h.call(h.ownerToken, 'POST', `/tokens/${r.json.id}/revoke`);
    }
    const over = await create(h.ownerToken, h.owner.id, shared);
    expect(over.status).toBe(429);
    expect(over.json.error.code).toBe('MB_RATE_LIMITED');
    h.clock.t += 3_600_001;
    expect((await create(h.ownerToken, h.owner.id, shared)).status).toBe(201);
  });
});

describe('demotion and the purge', () => {
  it('demoting an admin to member revokes their admin tokens, so re-promotion does not revive them', async () => {
    const admin = await mkAdmin(h);
    expect((await h.call(admin.token, 'GET', '/me')).status).toBe(200);
    const r = await h.call(h.ownerToken, 'PATCH', `/users/${admin.user.id}`, { role: 'member' });
    expect(r.status).toBe(200);
    const tokens = (await h.storage.tokens.list({ userId: admin.user.id, kind: 'admin', limit: 10 })).items;
    expect(tokens).toHaveLength(1);
    expect(tokens[0]?.revokedAt).toBeDefined();
    await h.call(h.ownerToken, 'PATCH', `/users/${admin.user.id}`, { role: 'admin' });
    expect((await h.call(admin.token, 'GET', '/me')).status).toBe(401);
  });

  it('demoting an owner to admin keeps their admin tokens; to member revokes them', async () => {
    const second = await mkUser(h, 'Sol', 'owner');
    const made = await h.call(h.ownerToken, 'POST', '/tokens', {
      kind: 'admin',
      userId: second.id,
      name: 'sol',
    });
    await h.call(h.ownerToken, 'PATCH', `/users/${second.id}`, { role: 'admin' });
    expect((await h.call(made.json.token, 'GET', '/me')).status).toBe(200);
    await h.call(h.ownerToken, 'PATCH', `/users/${second.id}`, { role: 'member' });
    expect((await h.storage.tokens.get(made.json.id))?.revokedAt).toBeDefined();
  });

  it('purges tokens revoked or expired before the audit retention, and keeps the rest', async () => {
    const make = async (name: string, over: { revokedAt?: number; expiresAt: number }) => {
      const t = await h.storage.tokens.create(
        {
          kind: 'device',
          userId: h.owner.id,
          workspaceId: shared.id,
          name,
          hash: await hashToken(newToken('device')),
          expiresAt: over.expiresAt,
        },
        T0 - 200 * DAY,
      );
      if (over.revokedAt !== undefined) await h.storage.tokens.revoke(t.id, over.revokedAt);
      return t.id;
    };
    const now = T0 + 1000 * DAY;
    const oldRevoked = await make('a', { revokedAt: now - 100 * DAY, expiresAt: now + DAY });
    const oldExpired = await make('b', { expiresAt: now - 100 * DAY });
    const recentRevoked = await make('c', { revokedAt: now - 10 * DAY, expiresAt: now + DAY });
    const recentExpired = await make('d', { expiresAt: now - 10 * DAY });
    const live = await make('e', { expiresAt: now + DAY });
    await purgeAudit(h.storage, 90, now);
    expect(await h.storage.tokens.get(oldRevoked)).toBeUndefined();
    expect(await h.storage.tokens.get(oldExpired)).toBeUndefined();
    for (const id of [recentRevoked, recentExpired, live])
      expect(await h.storage.tokens.get(id)).toBeDefined();
  });
});
