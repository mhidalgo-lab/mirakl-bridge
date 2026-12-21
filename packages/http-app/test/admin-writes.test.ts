// SPDX-License-Identifier: Apache-2.0
// The write switches through the admin API (ADR-0024): owner-only to turn on (workspace writes, the acknowledgement,
// the client approval policy, grant writes), anyone who may edit may turn off, device tokens that may write, and the
// audit rows of each.
import type { WorkspaceRecord } from '@mirakl-bridge/storage';
import { beforeEach, describe, expect, it } from 'vitest';
import { type Harness, mkAdmin, mkUser, setup, T0 } from './admin-harness.ts';

let h: Harness;
let ws: WorkspaceRecord;
beforeEach(async () => {
  h = await setup();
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

const actions = async () => (await h.storage.audit.list({ limit: 100 })).items;

describe('workspace write switches', () => {
  it('are off by default and owner-only to turn on', async () => {
    expect(ws).toMatchObject({ writes: false, writesExperimental: false, approvalPolicy: 'panel' });
    const admin = await mkAdmin(h);
    for (const patch of [{ writes: true }, { writesExperimental: true }, { approvalPolicy: 'client' }]) {
      const r = await h.call(admin.token, 'PATCH', `/workspaces/${ws.id}`, patch);
      expect(r.status, JSON.stringify(patch)).toBe(403);
    }
    expect(await h.storage.workspaces.get(ws.id)).toMatchObject({ writes: false, writesExperimental: false });
    const refused = (await actions()).filter(
      (a) => a.action === 'workspace.update' && a.outcome === 'refused',
    );
    expect(refused).toHaveLength(3);

    const on = await h.call(h.ownerToken, 'PATCH', `/workspaces/${ws.id}`, {
      writes: true,
      writesExperimental: true,
      approvalPolicy: 'client',
    });
    expect(on.status).toBe(200);
    expect(on.json).toMatchObject({ writes: true, writesExperimental: true, approvalPolicy: 'client' });
    expect((await actions()).some((a) => a.action === 'workspace.writes' && a.outcome === 'ok')).toBe(true);
  });

  it('can be turned off by an admin, who can also put the policy back to the panel', async () => {
    await h.call(h.ownerToken, 'PATCH', `/workspaces/${ws.id}`, {
      writes: true,
      writesExperimental: true,
      approvalPolicy: 'client',
    });
    const admin = await mkAdmin(h);
    // Setting what is already set is not turning anything on.
    expect(
      (await h.call(admin.token, 'PATCH', `/workspaces/${ws.id}`, { writes: true, name: 'East 2' })).status,
    ).toBe(200);
    const off = await h.call(admin.token, 'PATCH', `/workspaces/${ws.id}`, {
      writes: false,
      writesExperimental: false,
      approvalPolicy: 'panel',
    });
    expect(off.status).toBe(200);
    expect(off.json).toMatchObject({ writes: false, writesExperimental: false, approvalPolicy: 'panel' });
    expect((await actions()).filter((a) => a.action === 'workspace.writes')).toHaveLength(2);
  });

  it('refuses an unknown approval policy, and a create with a write switch needs an owner', async () => {
    expect(
      (await h.call(h.ownerToken, 'PATCH', `/workspaces/${ws.id}`, { approvalPolicy: 'anyone' })).status,
    ).toBe(400);
    const admin = await mkAdmin(h);
    const body = {
      slug: 'w2',
      name: 'W2',
      mode: 'personal',
      role: 'seller',
      groups: ['core'],
      instanceId: ws.instanceId,
    };
    expect((await h.call(admin.token, 'POST', '/workspaces', { ...body, writes: true })).status).toBe(403);
  });
});

describe('grant writes', () => {
  it('is owner-only to turn on and open to an admin to turn off', async () => {
    const mia = await mkUser(h, 'Mia');
    const admin = await mkAdmin(h);
    const refused = await h.call(admin.token, 'POST', '/grants', {
      workspaceId: ws.id,
      userId: mia.id,
      groups: ['core'],
      writes: true,
    });
    expect(refused.status).toBe(403);
    const made = await h.call(h.ownerToken, 'POST', '/grants', {
      workspaceId: ws.id,
      userId: mia.id,
      groups: ['core'],
      writes: true,
    });
    expect(made.status).toBe(201);
    expect(made.json.writes).toBe(true);
    const off = await h.call(admin.token, 'PATCH', `/grants/${made.json.id}`, { writes: false });
    expect(off.json.writes).toBe(false);
    expect((await h.call(admin.token, 'PATCH', `/grants/${made.json.id}`, { writes: true })).status).toBe(
      403,
    );
    expect((await h.call(h.ownerToken, 'PATCH', `/grants/${made.json.id}`, { writes: true })).status).toBe(
      200,
    );
    expect((await actions()).filter((a) => a.action === 'grant.writes')).toHaveLength(2);
  });
});

describe('device tokens that may write', () => {
  const make = (userId: string, writes?: boolean) =>
    h.call(h.ownerToken, 'POST', '/tokens', {
      kind: 'device',
      userId,
      workspaceId: ws.id,
      name: 'laptop',
      ...(writes === undefined ? {} : { writes }),
    });

  it('are read-only unless asked for, and only when the grant allows writes', async () => {
    const mia = await mkUser(h, 'Mia');
    await h.storage.grants.create(
      { workspaceId: ws.id, userId: mia.id, groups: ['core'], customerData: false, accounting: false },
      T0,
    );
    const plain = await make(mia.id);
    expect(plain.status).toBe(201);
    expect(plain.json.writes).toBe(false);
    const refused = await make(mia.id, true);
    expect(refused.status).toBe(422);
    expect(refused.json.error.message).toMatch(/^writes: /);

    const grant = (await h.storage.grants.list({ workspaceId: ws.id, userId: mia.id, limit: 1 })).items[0];
    await h.storage.grants.update(grant?.id as string, { writes: true });
    const ok = await make(mia.id, true);
    expect(ok.status).toBe(201);
    expect(ok.json.writes).toBe(true);
    expect(ok.json.hash).toBeUndefined();
    const listed = await h.call(h.ownerToken, 'GET', `/tokens?userId=${mia.id}`);
    expect(listed.json.items.map((t: { writes: boolean }) => t.writes).sort()).toEqual([false, true]);
    const rows = await actions();
    expect(rows.some((a) => a.action === 'token.create_writes' && a.outcome === 'ok')).toBe(true);
    expect(rows.some((a) => a.action === 'token.create' && a.outcome === 'ok')).toBe(true);
  });

  it('are never admin tokens', async () => {
    const r = await h.call(h.ownerToken, 'POST', '/tokens', {
      kind: 'admin',
      userId: h.owner.id,
      name: 'cli2',
      writes: true,
    });
    expect(r.status).toBe(422);
  });
});
