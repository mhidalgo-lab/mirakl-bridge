// SPDX-License-Identifier: Apache-2.0
// Quota settings and the usage view through the admin API (ADR-0028).

import { describe, expect, it } from 'vitest';
import { FAKE_OPERATOR_KEY } from '../../core/test/harness/index.ts';
import { INSTANCE, mkAdmin, mkUser, setup } from './admin-harness.ts';

async function world() {
  const h = await setup();
  const o = (method: string, path: string, body?: unknown) => h.call(h.ownerToken, method, path, body);
  const instance = (await o('POST', '/instances', INSTANCE)).json;
  const credential = (
    await o('POST', '/credentials', {
      instanceId: instance.id,
      name: 'op',
      role: 'operator',
      authKind: 'bearer',
      secret: FAKE_OPERATOR_KEY,
    })
  ).json;
  const ws = (
    await o('POST', '/workspaces', {
      slug: 'ops',
      name: 'Operations',
      instanceId: instance.id,
      credentialId: credential.id,
      groups: ['core'],
    })
  ).json;
  const user = await mkUser(h, 'Mia');
  return { h, o, ws, user };
}

describe('quotas in the admin API', () => {
  it('keeps the ordinary audit name when anything but quotas changes', async () => {
    const { o, ws, user } = await world();
    const grant = await o('POST', '/grants', {
      workspaceId: ws.id,
      userId: user.id,
      groups: ['core'],
      shopIds: [3],
    });
    const last = async (kind: string) =>
      (await o('GET', '/audit')).json.items.find((r: { action: string }) => r.action.startsWith(`${kind}.`))
        .action;
    for (const quotas of [{}, { callsPerDay: 5 }]) {
      const path = `/grants/${grant.json.id}`;
      expect((await o('PATCH', path, { quotas: { callsPerDay: 9 } })).status).toBe(200);
      expect(await last('grant')).toBe('grant.quotas');
      expect((await o('PATCH', path, { shopIds: null, groups: ['core', 'orders'], quotas })).status).toBe(
        200,
      );
      expect(await last('grant'), JSON.stringify(quotas)).toBe('grant.update');
      expect((await o('PATCH', `/workspaces/${ws.id}`, { groups: ['core', 'orders'], quotas })).status).toBe(
        200,
      );
      expect(await last('workspace'), JSON.stringify(quotas)).toBe('workspace.update');
    }
  });

  it('sets, merges and removes them, for admins too, with their own audit action', async () => {
    const { h, o, ws, user } = await world();
    expect(ws).not.toHaveProperty('quotas');
    const admin = await mkAdmin(h);
    const a = (method: string, path: string, body?: unknown) => h.call(admin.token, method, path, body);
    const set = await a('PATCH', `/workspaces/${ws.id}`, {
      quotas: { callsPerDay: 10, upstreamPerMonth: 100 },
    });
    expect(set.status).toBe(200);
    expect(set.json.quotas).toEqual({ callsPerDay: 10, upstreamPerMonth: 100 });
    expect((await a('PATCH', `/workspaces/${ws.id}`, { quotas: { callsPerDay: null } })).json.quotas).toEqual(
      { upstreamPerMonth: 100 },
    );
    const grant = await a('POST', '/grants', {
      workspaceId: ws.id,
      userId: user.id,
      groups: ['core'],
      quotas: { upstreamPerMonth: 'unlimited' },
    });
    expect(grant.status).toBe(201);
    expect(grant.json.quotas).toEqual({ upstreamPerMonth: 'unlimited' });
    const patched = await a('PATCH', `/grants/${grant.json.id}`, {
      quotas: { upstreamPerMonth: null, callsPerMonth: 3 },
    });
    expect(patched.json.quotas).toEqual({ callsPerMonth: 3 });
    const actions = (await o('GET', '/audit')).json.items.map((r: { action: string }) => r.action);
    expect(actions).toContain('workspace.quotas');
    expect(actions).toContain('grant.quotas');
  });

  it('refuses values that are not a quota', async () => {
    const { o, ws, user } = await world();
    for (const quotas of [
      { callsPerDay: 0 },
      { callsPerDay: 1.5 },
      { callsPerDay: 'unlimited' },
      { perHour: 1 },
    ])
      expect((await o('PATCH', `/workspaces/${ws.id}`, { quotas })).status, JSON.stringify(quotas)).toBe(400);
    expect(
      (
        await o('POST', '/grants', {
          workspaceId: ws.id,
          userId: user.id,
          groups: [],
          quotas: { callsPerDay: -1 },
        })
      ).status,
    ).toBe(400);
  });

  it('lists what each person used, and counts nobody without a quota', async () => {
    const { h, o, ws, user } = await world();
    const grant = (await o('POST', '/grants', { workspaceId: ws.id, userId: user.id, groups: ['core'] }))
      .json;
    const other = await mkUser(h, 'Noa');
    await o('POST', '/grants', {
      workspaceId: ws.id,
      userId: other.id,
      groups: ['core'],
      quotas: { callsPerDay: 4 },
    });
    let usage = (await o('GET', `/workspaces/${ws.id}/usage`)).json;
    expect(usage.items).toHaveLength(2);
    const mine = () => usage.items.find((i: { grantId: string }) => i.grantId === grant.id);
    expect(mine()).toEqual({ grantId: grant.id, userId: user.id, email: user.email, quotas: {} });
    expect(usage.items.find((i: { userId: string }) => i.userId === other.id).usage).toEqual({
      callsDay: 0,
      callsMonth: 0,
      upstreamDay: 0,
      upstreamMonth: 0,
    });
    await h.storage.workspaces.update(ws.id, { quotas: { callsPerDay: 10 } });
    await h.storage.quotas.charge(grant.id, { callsPerDay: 10 }, 2, h.clock.t);
    usage = (await o('GET', `/workspaces/${ws.id}/usage?limit=10`)).json;
    expect(mine()).toMatchObject({ quotas: { callsPerDay: 10 }, usage: { callsDay: 1, upstreamDay: 2 } });
    expect(usage.dayResetsAt).toBeGreaterThan(h.clock.t);
    expect((await o('GET', '/workspaces/wsp_aaaaaaaaaaaaaaaaaaaaaaaaaa/usage')).status).toBe(404);
  });
});
