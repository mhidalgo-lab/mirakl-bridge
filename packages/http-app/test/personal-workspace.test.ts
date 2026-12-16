// SPDX-License-Identifier: Apache-2.0
// Personal workspaces (ADR-0022, P4-07): a person's own key is usable by that person and nobody else. Through the real
// app: the admin REST route that stores and deletes keys, the MCP endpoint that uses them, and the fake instance with
// per-person keys (aliases of the one operator key, so that every upstream request shows whose key it carried).
import { hashToken, newToken } from '@mirakl-bridge/auth';
import type { FetchLike } from '@mirakl-bridge/core';
import type { Storage, WorkspaceRecord } from '@mirakl-bridge/storage';
import { describe, expect, it } from 'vitest';
import { FAKE_OPERATOR_KEY, FAKE_SELLER_KEY, FakeMirakl } from '../../core/test/harness/index.ts';
import { bootstrapOwner } from '../src/admin/index.ts';
import { FIXED_NOW, type Harness, harness, rpc } from './helpers.ts';

const KEYS = {
  ada: 'op-key-ada-0a1b2c3d4e5f6a7b8c9d',
  ben: 'op-key-ben-9d8c7b6a5f4e3d2c1b0a',
  adaNew: 'op-key-ada-second-7e6f5a4b3c2d1e0f',
} as const;

interface World {
  readonly h: Harness;
  readonly calls: string[];
  readonly admin: string;
  readonly adminId: string;
  readonly ada: { id: string; token: string; tokenId: string; grantId: string };
  readonly ben: { id: string; token: string; tokenId: string; grantId: string };
  readonly pw: WorkspaceRecord;
  readonly other: { slug: string; token: string; userId: string };
  api(
    method: string,
    path: string,
    body?: unknown,
    token?: string,
  ): Promise<{ status: number; json: any; text: string }>;
  setKey(user: string, secret: string, token?: string): Promise<{ status: number; json: any; text: string }>;
  call(token: string, slug?: string): Promise<{ status: number; text: string }>;
  everything(): Promise<string>;
}

const ALIASES: Record<string, string> = {
  [KEYS.ada]: FAKE_OPERATOR_KEY,
  [KEYS.ben]: FAKE_OPERATOR_KEY,
  [KEYS.adaNew]: FAKE_OPERATOR_KEY,
};

async function deviceFor(
  storage: Storage,
  userId: string,
  workspaceId: string,
): Promise<{ token: string; tokenId: string }> {
  const token = newToken('device');
  const rec = await storage.tokens.create(
    {
      kind: 'device',
      userId,
      workspaceId,
      name: 'laptop',
      hash: await hashToken(token),
      expiresAt: FIXED_NOW + 86_400_000,
    },
    FIXED_NOW,
  );
  return { token, tokenId: rec.id };
}

export async function world(): Promise<World> {
  const calls: string[] = [];
  const fake = new FakeMirakl();
  const fetch: FetchLike = (url, init) => {
    const headers = new Headers(init.headers);
    const presented = headers.get('authorization') ?? '';
    calls.push(presented);
    const bare = presented.replace(/^Bearer /, '');
    const alias = ALIASES[bare];
    if (alias !== undefined) headers.set('authorization', `Bearer ${alias}`);
    return fake.fetch(url, { ...init, headers });
  };
  const h = await harness({
    fetch,
    config: {
      rateLimits: {
        perUserPerMinute: 1000,
        perDevicePerMinute: 1000,
        perAdminPerMinute: 1000,
        authFailuresPerMinute: 50,
      },
    },
  });
  const { storage } = h;
  const instance = await storage.instances.byName('harbor');
  if (instance === undefined) throw new Error('no instance');
  const boot = await bootstrapOwner(storage, { name: 'Oona Owner', email: 'oona@example.com' }, FIXED_NOW);
  const mkWs = (slug: string) =>
    storage.workspaces.create(
      {
        slug,
        name: `Workspace ${slug}`,
        mode: 'personal',
        instanceId: instance.id,
        role: 'operator',
        groups: ['core', 'orders'],
        customerData: false,
        accounting: false,
      },
      FIXED_NOW,
    );
  const pw = await mkWs('personal-orders');
  const mkUser = async (name: string, email: string, workspaceId: string) => {
    const user = await storage.users.create({ name, email, role: 'member' }, FIXED_NOW);
    const grant = await storage.grants.create(
      { workspaceId, userId: user.id, groups: ['core', 'orders'], customerData: false, accounting: false },
      FIXED_NOW,
    );
    const dev = await deviceFor(storage, user.id, workspaceId);
    return { id: user.id, grantId: grant.id, ...dev };
  };
  const ada = await mkUser('Ada Harbor', 'ada@example.com', pw.id);
  const ben = await mkUser('Ben Quay', 'ben@example.com', pw.id);
  const seeded = await h.seed({ slug: 'shared-stored' });
  const api: World['api'] = async (method, path, body, token = boot.token) => {
    const res = await h.request(`/admin/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, json, text };
  };
  return {
    h,
    calls,
    admin: boot.token,
    adminId: boot.user.id,
    ada,
    ben,
    pw,
    other: { slug: seeded.slug, token: seeded.token, userId: seeded.userId },
    api,
    setKey: (user, secret, token) => api('PUT', `/workspaces/${pw.id}/grants/${user}/key`, { secret }, token),
    async call(token, slug = pw.slug) {
      const res = await h.mcp(
        `/w/${slug}/mcp`,
        token,
        rpc('tools/call', { name: 'get_order', arguments: { order_id: 'ORD-1001-A' } }),
      );
      return { status: res.status, text: await res.text() };
    },
    async everything() {
      const out: unknown[] = [];
      for (const repo of ['users', 'audit', 'tokens', 'workspaces', 'credentials', 'grants'] as const) {
        let after: string | undefined;
        do {
          const page = await (
            storage[repo] as unknown as {
              list(q: object): Promise<{ items: readonly unknown[]; next?: string | undefined }>;
            }
          ).list({ limit: 100, ...(after === undefined ? {} : { after }) });
          out.push(...page.items);
          after = page.next;
        } while (after !== undefined);
      }
      return [JSON.stringify(out), ...h.logs].join('\n');
    },
  };
}

const keyCalls = (w: World, key: string): number => w.calls.filter((c) => c === `Bearer ${key}`).length;
const SECRETS = Object.values(KEYS);

describe('storing a personal key (admin API)', () => {
  it('stores a probed, sealed key owned by the person, for the workspace’s own instance and role', async () => {
    const w = await world();
    const r = await w.setKey(w.ada.id, KEYS.ada);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      role: 'operator',
      userId: w.ada.id,
      hint: `…${KEYS.ada.slice(-4)}`,
      validation: { status: 'ok' },
    });
    expect(r.json.instanceId).toBe(w.pw.instanceId);
    expect(r.json.sealed).toBeUndefined();
    expect(r.text).not.toContain(KEYS.ada);
    const grant = await w.h.storage.grants.get(w.ada.grantId);
    expect(grant?.credentialId).toBe(r.json.id);
    const stored = await w.h.storage.credentials.get(r.json.id);
    expect(JSON.stringify(stored?.sealed)).not.toContain(KEYS.ada);
    expect(keyCalls(w, KEYS.ada)).toBeGreaterThan(0); // the probe
    const rows = (await w.h.storage.audit.list({ limit: 50 })).items.filter(
      (a) => a.action === 'personal-key.set',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      outcome: 'ok',
      targetId: r.json.id,
      workspaceId: w.pw.id,
      userId: w.adminId,
    });
  });

  it('replaces atomically: one key per person and workspace, the old credential is deleted', async () => {
    const w = await world();
    const first = await w.setKey(w.ada.id, KEYS.ada);
    const second = await w.setKey(w.ada.id, KEYS.adaNew);
    expect(second.status).toBe(200);
    expect(second.json.id).not.toBe(first.json.id);
    expect(await w.h.storage.credentials.get(first.json.id)).toBeUndefined();
    expect((await w.h.storage.grants.get(w.ada.grantId))?.credentialId).toBe(second.json.id);
    expect(await w.h.storage.personalKeys.count(w.ada.id)).toBe(1);
  });

  it('refuses a key that fails the probe or has the other role, and stores nothing', async () => {
    const w = await world();
    const bad = await w.setKey(w.ada.id, 'op-key-unknown-0000000000');
    expect(bad.status).toBe(422);
    expect(bad.json.error.code).toBe('MB_UPSTREAM_AUTH');
    const wrongRole = await w.setKey(w.ada.id, FAKE_SELLER_KEY);
    expect(wrongRole.status).toBe(422);
    expect(['MB_UPSTREAM_AUTH', 'MB_ROLE_UNSUPPORTED']).toContain(wrongRole.json.error.code);
    expect((await w.h.storage.grants.get(w.ada.grantId))?.credentialId).toBeUndefined();
    expect(await w.h.storage.personalKeys.count(w.ada.id)).toBe(0);
    const refused = (await w.h.storage.audit.list({ limit: 50 })).items.filter(
      (a) => a.action === 'personal-key.set' && a.outcome === 'refused',
    );
    expect(refused).toHaveLength(2);
    expect(await w.everything()).not.toContain('op-key-unknown-0000000000');
  });

  it('only for a personal workspace and a person with a grant there', async () => {
    const w = await world();
    const notPersonal = await w.api(
      'PUT',
      `/workspaces/${(await w.h.storage.workspaces.bySlug(w.other.slug))?.id}/grants/${w.other.userId}/key`,
      { secret: KEYS.ada },
    );
    expect(notPersonal.status).toBe(422);
    const stranger = await w.h.storage.users.create(
      { name: 'Sol', email: 'sol@example.com', role: 'member' },
      FIXED_NOW,
    );
    expect((await w.setKey(stranger.id, KEYS.ada)).status).toBe(422);
    expect(
      (await w.api('PUT', `/workspaces/wsp_${'a'.repeat(26)}/grants/${w.ada.id}/key`, { secret: KEYS.ada }))
        .status,
    ).toBe(404);
    expect(
      (await w.api('PUT', `/workspaces/${w.pw.id}/grants/not-an-id/key`, { secret: KEYS.ada })).status,
    ).toBe(404);
    expect(await w.h.storage.personalKeys.count(stranger.id)).toBe(0);
  });

  it('is an admin route: a device token and a missing token are refused; the instance is never a choice', async () => {
    const w = await world();
    expect((await w.setKey(w.ada.id, KEYS.ada, w.ada.token)).status).toBe(401);
    const noAuth = await w.h.request(`/admin/api/v1/workspaces/${w.pw.id}/grants/${w.ada.id}/key`, {
      method: 'PUT',
    });
    expect(noAuth.status).toBe(401);
    const extra = await w.api('PUT', `/workspaces/${w.pw.id}/grants/${w.ada.id}/key`, {
      secret: KEYS.ada,
      instanceId: 'ins_x',
    });
    expect(extra.status).toBe(400);
    expect(extra.json.error.code).toBe('MB_INPUT_INVALID');
  });

  it('holds at most 20 personal keys per person', async () => {
    const w = await world();
    const { storage } = w.h;
    const instanceId = w.pw.instanceId;
    for (let i = 0; i < 20; i++) {
      w.h.clock.advance(2 * 60_000); // the probe limit (10 per 10 minutes) is not what this test is about
      const ws = await storage.workspaces.create(
        {
          slug: `extra-${i}`,
          name: `Extra ${i}`,
          mode: 'personal',
          instanceId,
          role: 'operator',
          groups: ['core'],
          customerData: false,
          accounting: false,
        },
        FIXED_NOW,
      );
      await storage.grants.create(
        { workspaceId: ws.id, userId: w.ada.id, groups: ['core'], customerData: false, accounting: false },
        FIXED_NOW,
      );
      const r = await w.api('PUT', `/workspaces/${ws.id}/grants/${w.ada.id}/key`, { secret: KEYS.ada });
      expect(r.status, `key ${i}`).toBe(200);
    }
    w.h.clock.advance(11 * 60_000);
    const over = await w.setKey(w.ada.id, KEYS.ada);
    expect(over.status).toBe(409);
    expect(await storage.personalKeys.count(w.ada.id)).toBe(20);
    w.h.clock.advance(11 * 60_000);
    // replacing one of the twenty is still allowed
    const ws0 = await storage.workspaces.bySlug('extra-0');
    expect(
      (await w.api('PUT', `/workspaces/${ws0?.id}/grants/${w.ada.id}/key`, { secret: KEYS.adaNew })).status,
    ).toBe(200);
    expect(await storage.personalKeys.count(w.ada.id)).toBe(20);
  });
});

describe('probes of a personal key are limited per person (review A4)', () => {
  it('answers 429 before any upstream request after 10 checks in 10 minutes, and again after the window', async () => {
    const w = await world();
    for (let i = 0; i < 10; i++) expect((await w.setKey(w.ada.id, KEYS.ada)).status, `try ${i}`).toBe(200);
    const upstream = w.calls.length;
    const over = await w.setKey(w.ada.id, KEYS.ada);
    expect(over.status).toBe(429);
    expect(over.json.error.code).toBe('MB_RATE_LIMITED');
    expect(w.calls.length).toBe(upstream); // refused before the probe
    // someone else is not affected, and the window ends
    expect((await w.setKey(w.ben.id, KEYS.ben)).status).toBe(200);
    w.h.clock.advance(10 * 60_000 + 1);
    expect((await w.setKey(w.ada.id, KEYS.ada)).status).toBe(200);
  });
});

describe('the generic credential routes act on shared credentials only (review A2)', () => {
  it('list, get, validate, replace and delete answer not found for a personal key, for admins and owners', async () => {
    const w = await world();
    expect((await w.setKey(w.ada.id, KEYS.ada)).status).toBe(200);
    const grant = await w.h.storage.grants.get(w.ada.grantId);
    const personalId = grant?.credentialId as string;
    expect(personalId).toBeDefined();
    const shared = (await w.h.storage.workspaces.bySlug('shared-stored'))?.credentialId as string;
    expect(shared).toBeDefined();
    // an admin (not an owner) and the owner
    const admin = await w.h.storage.users.create(
      { name: 'Ann', email: 'ann@example.com', role: 'admin' },
      FIXED_NOW,
    );
    const text = newToken('admin');
    await w.h.storage.tokens.create(
      {
        kind: 'admin',
        userId: admin.id,
        name: 'cli',
        hash: await hashToken(text),
        expiresAt: FIXED_NOW + 86_400_000,
      },
      FIXED_NOW,
    );
    for (const token of [w.admin, text]) {
      const list = await w.api('GET', '/credentials', undefined, token);
      expect(list.status).toBe(200);
      const ids = list.json.items.map((c: { id: string }) => c.id);
      expect(ids).toContain(shared);
      expect(ids).not.toContain(personalId);
      expect((await w.api('GET', `/credentials/${personalId}`, undefined, token)).status).toBe(404);
      expect((await w.api('GET', `/credentials/${shared}`, undefined, token)).status).toBe(200);
      const before = w.calls.length;
      expect((await w.api('POST', `/credentials/${personalId}/validate`, undefined, token)).status).toBe(404);
      expect(w.calls.length).toBe(before); // no probe with the person's key
    }
    expect((await w.api('PUT', `/credentials/${personalId}/secret`, { secret: KEYS.adaNew })).status).toBe(
      404,
    );
    expect((await w.api('DELETE', `/credentials/${personalId}`)).status).toBe(404);
    expect((await w.h.storage.credentials.get(personalId))?.userId).toBe(w.ada.id);
    // the personal-key route still works
    expect((await w.api('DELETE', `/workspaces/${w.pw.id}/grants/${w.ada.id}/key`)).status).toBe(204);
  });
});

describe('using a personal key (MCP)', () => {
  it('a person without a key gets MB_WORKSPACE_UNAVAILABLE with a hint to store one', async () => {
    const w = await world();
    const r = await w.call(w.ben.token);
    expect(r.status).toBe(503);
    const body = JSON.parse(r.text);
    expect(body.error.code).toBe('MB_WORKSPACE_UNAVAILABLE');
    expect(body.error.hint).toContain('/account/keys');
    expect(w.calls).toHaveLength(0);
  });

  it('a call uses only the caller’s own key: B never uses A’s credential', async () => {
    const w = await world();
    expect((await w.setKey(w.ada.id, KEYS.ada)).status).toBe(200);
    // Ben has no key: unavailable, and nothing is sent upstream with Ada's key.
    const before = keyCalls(w, KEYS.ada);
    expect((await w.call(w.ben.token)).status).toBe(503);
    expect(keyCalls(w, KEYS.ada)).toBe(before);
    const adaCall = await w.call(w.ada.token);
    expect(adaCall.status).toBe(200);
    expect(keyCalls(w, KEYS.ada)).toBeGreaterThan(before);
    expect((await w.setKey(w.ben.id, KEYS.ben)).status).toBe(200);
    const adaBefore = keyCalls(w, KEYS.ada);
    const benBefore = keyCalls(w, KEYS.ben);
    expect((await w.call(w.ben.token)).status).toBe(200);
    expect(keyCalls(w, KEYS.ben)).toBeGreaterThan(benBefore);
    expect(keyCalls(w, KEYS.ada)).toBe(adaBefore);
    expect((await w.call(w.ada.token)).status).toBe(200);
    expect(keyCalls(w, KEYS.ben)).toBe(keyCalls(w, KEYS.ben));
  });

  it('a token of another workspace, an admin token and a revoked token cannot use the key', async () => {
    const w = await world();
    await w.setKey(w.ada.id, KEYS.ada);
    const before = keyCalls(w, KEYS.ada);
    expect((await w.call(w.other.token)).status).toBe(401); // a device token of another workspace, on this slug
    expect((await w.call(w.admin)).status).toBe(401); // an admin token is not a device token
    await w.h.storage.tokens.revoke(w.ada.tokenId, FIXED_NOW);
    expect((await w.call(w.ada.token)).status).toBe(401);
    expect(keyCalls(w, KEYS.ada)).toBe(before);
  });

  it('an owner’s or admin’s own device token does not reach a key they have not stored', async () => {
    const w = await world();
    await w.setKey(w.ada.id, KEYS.ada);
    const grant = await w.h.storage.grants.create(
      {
        workspaceId: w.pw.id,
        userId: w.adminId,
        groups: ['core', 'orders'],
        customerData: false,
        accounting: false,
      },
      FIXED_NOW,
    );
    expect(grant.credentialId).toBeUndefined();
    const dev = await deviceFor(w.h.storage, w.adminId, w.pw.id);
    const before = keyCalls(w, KEYS.ada);
    expect((await w.call(dev.token)).status).toBe(503);
    expect(keyCalls(w, KEYS.ada)).toBe(before);
  });

  it('keeps upstream limits per credential: each person has their own', async () => {
    const w = await world();
    await w.setKey(w.ada.id, KEYS.ada);
    await w.setKey(w.ben.id, KEYS.ben);
    const rowAda = await w.h.storage.access(await hashToken(w.ada.token), w.pw.slug, FIXED_NOW);
    const rowBen = await w.h.storage.access(await hashToken(w.ben.token), w.pw.slug, FIXED_NOW);
    expect(rowAda?.credential?.id).toBeDefined();
    expect(rowBen?.credential?.id).toBeDefined();
    expect(rowAda?.credential?.id).not.toBe(rowBen?.credential?.id);
    expect(rowAda?.credential?.userId).toBe(w.ada.id);
    expect(rowBen?.credential?.userId).toBe(w.ben.id);
  });
});

describe('the access query joins a personal key only when everything agrees', () => {
  it('a key owned by another user, or for another role, is not joined', async () => {
    const w = await world();
    const { storage } = w.h;
    await w.setKey(w.ada.id, KEYS.ada);
    const hashAda = await hashToken(w.ada.token);
    expect((await storage.access(hashAda, w.pw.slug, FIXED_NOW))?.credential?.userId).toBe(w.ada.id);
    // The storage refuses to point a grant at a key that is not the person's (guard of personalKeys.set).
    const ws = await storage.workspaces.get(w.pw.id);
    await expect(
      storage.personalKeys.set(
        {
          grantId: w.ben.grantId,
          userId: w.ada.id, // not Ben's grant
          workspaceId: w.pw.id,
          instanceId: w.pw.instanceId,
          role: 'operator',
          maxPerUser: 20,
          credential: {
            id: `crd_${'b'.repeat(26)}`,
            name: 'sneaky',
            authKind: 'bearer',
            sealed: { v: 1, kv: 1, dk: 'x', iv: 'y', ct: 'z' },
            hint: 'abcd',
          },
        },
        FIXED_NOW,
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      storage.personalKeys.set(
        {
          grantId: w.ben.grantId,
          userId: w.ben.id,
          workspaceId: w.pw.id,
          instanceId: w.pw.instanceId,
          role: 'seller', // the workspace is operator
          maxPerUser: 20,
          credential: {
            id: `crd_${'c'.repeat(26)}`,
            name: 'wrongrole',
            authKind: 'api-key',
            sealed: { v: 1, kv: 1, dk: 'x', iv: 'y', ct: 'z' },
            hint: 'abcd',
          },
        },
        FIXED_NOW,
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(ws?.mode).toBe('personal');
    expect(
      (await storage.access(await hashToken(w.ben.token), w.pw.slug, FIXED_NOW))?.credential,
    ).toBeUndefined();
  });

  it('a stored workspace cannot be built on a personal key', async () => {
    const w = await world();
    const k = await w.setKey(w.ada.id, KEYS.ada);
    await expect(
      w.h.storage.workspaces.create(
        {
          slug: 'stolen',
          name: 'Stolen',
          mode: 'stored',
          instanceId: w.pw.instanceId,
          credentialId: k.json.id,
          role: 'operator',
          groups: ['core'],
          customerData: false,
          accounting: false,
        },
        FIXED_NOW,
      ),
    ).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('deleting', () => {
  it('DELETE removes the key, the grant keeps working as "no key yet"', async () => {
    const w = await world();
    const k = await w.setKey(w.ada.id, KEYS.ada);
    const del = await w.api('DELETE', `/workspaces/${w.pw.id}/grants/${w.ada.id}/key`);
    expect(del.status).toBe(204);
    expect(await w.h.storage.credentials.get(k.json.id)).toBeUndefined();
    expect((await w.h.storage.grants.get(w.ada.grantId))?.credentialId).toBeUndefined();
    expect((await w.call(w.ada.token)).status).toBe(503);
    expect((await w.api('DELETE', `/workspaces/${w.pw.id}/grants/${w.ada.id}/key`)).status).toBe(404);
    const rows = (await w.h.storage.audit.list({ limit: 50 })).items.filter(
      (a) => a.action === 'personal-key.delete',
    );
    expect(rows.map((r) => r.outcome).sort()).toEqual(['ok', 'refused']);
  });

  it('deleting the grant deletes the key', async () => {
    const w = await world();
    const k = await w.setKey(w.ada.id, KEYS.ada);
    await w.api('DELETE', `/grants/${w.ada.grantId}`);
    expect(await w.h.storage.credentials.get(k.json.id)).toBeUndefined();
    expect(await w.h.storage.personalKeys.count(w.ada.id)).toBe(0);
    expect((await w.call(w.ada.token)).status).toBe(401);
  });

  it('erasing the person deletes the key; deleting the workspace deletes every key on it', async () => {
    const w = await world();
    const a = await w.setKey(w.ada.id, KEYS.ada);
    const b = await w.setKey(w.ben.id, KEYS.ben);
    expect((await w.api('POST', `/users/${w.ada.id}/erase`)).status).toBeLessThan(300);
    expect(await w.h.storage.credentials.get(a.json.id)).toBeUndefined();
    expect(await w.h.storage.credentials.get(b.json.id)).toBeDefined();
    await w.api('DELETE', `/workspaces/${w.pw.id}`);
    expect(await w.h.storage.credentials.get(b.json.id)).toBeUndefined();
  });
});

describe('no secret leaks', () => {
  it('a key appears in no response, stored row, audit row or log line', async () => {
    const w = await world();
    const seen: string[] = [];
    for (const user of [w.ada, w.ben]) {
      const r = await w.setKey(user.id, user === w.ada ? KEYS.ada : KEYS.ben);
      seen.push(r.text);
    }
    seen.push((await w.setKey(w.ada.id, KEYS.adaNew)).text);
    seen.push((await w.call(w.ada.token)).text, (await w.call(w.ben.token)).text);
    seen.push((await w.api('GET', '/credentials')).text, (await w.api('GET', '/grants')).text);
    seen.push((await w.api('GET', '/audit')).text);
    const all = [...seen, await w.everything()].join('\n');
    for (const secret of SECRETS) expect(all).not.toContain(secret);
  });
});
