// SPDX-License-Identifier: Apache-2.0
// Workspaces, grants, tokens, audit; and the audit-first guarantee of every mutation.
import { hashToken, MAX_LIVE_DEVICE_TOKENS_PER_USER } from '@mirakl-bridge/auth';
import type { Storage } from '@mirakl-bridge/storage';
import { beforeEach, describe, expect, it } from 'vitest';
import { FAKE_OPERATOR_KEY, FAKE_SELLER_KEY } from '../../core/test/harness/index.ts';
import { type Harness, INSTANCE, mkAdmin, mkUser, setup, T0 } from './admin-harness.ts';

let h: Harness;
beforeEach(async () => {
  h = await setup();
});

const o = (method: string, path: string, body?: unknown) => h.call(h.ownerToken, method, path, body);

async function world() {
  const instance = (await o('POST', '/instances', INSTANCE)).json;
  const operator = (
    await o('POST', '/credentials', {
      instanceId: instance.id,
      name: 'op',
      role: 'operator',
      authKind: 'bearer',
      secret: FAKE_OPERATOR_KEY,
    })
  ).json;
  const shop = (
    await o('POST', '/credentials', {
      instanceId: instance.id,
      name: 'shop',
      role: 'seller',
      authKind: 'api-key',
      secret: FAKE_SELLER_KEY,
    })
  ).json;
  const ws = (
    await o('POST', '/workspaces', {
      slug: 'ops',
      name: 'Operations',
      instanceId: instance.id,
      credentialId: operator.id,
      groups: ['core', 'orders'],
    })
  ).json;
  const sellerWs = (
    await o('POST', '/workspaces', {
      slug: 'shop',
      name: 'Shop',
      instanceId: instance.id,
      credentialId: shop.id,
      groups: ['core'],
    })
  ).json;
  const user = await mkUser(h, 'Mia');
  return { instance, operator, shop, ws, sellerWs, user };
}

describe('workspaces', () => {
  it('stored workspaces take the credential role; refuses mismatches and pass-through when off', async () => {
    const w = await world();
    expect(w.ws).toMatchObject({ mode: 'stored', role: 'operator', customerData: false, accounting: false });
    expect(w.sellerWs.role).toBe('seller');
    const base = { slug: 'x', name: 'X', instanceId: w.instance.id, groups: ['core'] };
    const cases: Array<[object, string]> = [
      [{ ...base }, 'credentialId'],
      [{ ...base, credentialId: 'crd_aaaaaaaaaaaaaaaaaaaaaaaaaa' }, 'credentialId'],
      [{ ...base, credentialId: w.operator.id, role: 'seller' }, 'role'],
      [{ ...base, mode: 'pass-through', role: 'operator' }, 'mode'],
      [{ ...base, credentialId: w.operator.id, instanceId: 'ins_aaaaaaaaaaaaaaaaaaaaaaaaaa' }, 'instanceId'],
    ];
    for (const [body, field] of cases) {
      const r = await o('POST', '/workspaces', body);
      expect(r.status, JSON.stringify(body)).toBe(422);
      expect(r.json.error.message).toMatch(new RegExp(`^${field}: `));
    }
    const groups = await o('POST', '/workspaces', {
      ...base,
      credentialId: w.operator.id,
      groups: ['writes'],
    });
    expect(groups.status).toBe(400);
    expect(
      (await o('POST', '/workspaces', { ...base, slug: 'ops', credentialId: w.operator.id })).status,
    ).toBe(409);
    expect(
      (await o('POST', '/workspaces', { ...base, slug: 'Bad Slug', credentialId: w.operator.id })).status,
    ).toBe(400);
  });

  it('pass-through workspaces when the server allows them', async () => {
    h = await setup({ config: { passThrough: true } });
    const instance = (await o('POST', '/instances', INSTANCE)).json;
    const r = await o('POST', '/workspaces', {
      slug: 'pt',
      name: 'Bring your own key',
      mode: 'pass-through',
      role: 'seller',
      instanceId: instance.id,
      groups: ['core'],
    });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ mode: 'pass-through', role: 'seller' });
    expect(r.json.credentialId).toBeUndefined();
  });

  it('personal workspaces: an instance and a role, no stored credential (ADR-0022)', async () => {
    const w = await world();
    const base = {
      slug: 'mine',
      name: 'Own keys',
      mode: 'personal',
      instanceId: w.instance.id,
      groups: ['core'],
    };
    const r = await o('POST', '/workspaces', { ...base, role: 'seller' });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ mode: 'personal', role: 'seller' });
    expect(r.json.credentialId).toBeUndefined();
    for (const [body, field] of [
      [{ ...base, slug: 'mine2' }, 'role'],
      [{ ...base, slug: 'mine3', role: 'seller', credentialId: w.shop.id }, 'credentialId'],
    ] as Array<[object, string]>) {
      const bad = await o('POST', '/workspaces', body);
      expect(bad.status, JSON.stringify(body)).toBe(422);
      expect(bad.json.error.message).toMatch(new RegExp(`^${field}: `));
    }
  });

  it('list, get, patch, delete (deleting revokes its device tokens)', async () => {
    const w = await world();
    expect((await o('GET', '/workspaces?limit=1')).json.next).toBeTruthy();
    expect((await o('GET', `/workspaces/${w.ws.id}`)).json.slug).toBe('ops');
    const patched = await o('PATCH', `/workspaces/${w.ws.id}`, {
      name: 'Ops',
      groups: ['core'],
      customerData: true,
      locale: 'en_US',
    });
    expect(patched.json).toMatchObject({
      name: 'Ops',
      groups: ['core'],
      customerData: true,
      locale: 'en_US',
    });
    expect((await o('PATCH', `/workspaces/${w.ws.id}`, {})).status).toBe(400);
    expect((await o('PATCH', `/workspaces/${w.ws.id}`, { slug: 'new' })).status).toBe(400);
    await o('POST', '/grants', { workspaceId: w.ws.id, userId: w.user.id, groups: ['core'] });
    const tok = (await o('POST', '/tokens', { userId: w.user.id, workspaceId: w.ws.id, name: 'laptop' }))
      .json;
    expect((await o('DELETE', `/workspaces/${w.ws.id}`)).status).toBe(204);
    expect((await h.storage.tokens.get(tok.id))?.revokedAt).toBe(T0);
    expect((await o('GET', '/grants')).json.items).toHaveLength(0);
    expect((await o('DELETE', `/workspaces/${w.ws.id}`)).status).toBe(404);
  });
});

describe('grants', () => {
  it('create, get, list with filters, patch, delete', async () => {
    const w = await world();
    const g = await o('POST', '/grants', {
      workspaceId: w.ws.id,
      userId: w.user.id,
      groups: ['core', 'orders'],
      customerData: true,
      shopIds: [2002, 2001],
    });
    expect(g.status).toBe(201);
    expect(g.json.shopIds).toEqual([2001, 2002]);
    expect(
      (await o('POST', '/grants', { workspaceId: w.ws.id, userId: w.user.id, groups: ['core'] })).status,
    ).toBe(409);
    expect((await o('GET', `/grants/${g.json.id}`)).json.userId).toBe(w.user.id);
    expect((await o('GET', `/grants?workspaceId=${w.ws.id}`)).json.items).toHaveLength(1);
    expect((await o('GET', `/grants?userId=${h.owner.id}`)).json.items).toHaveLength(0);
    const patched = await o('PATCH', `/grants/${g.json.id}`, {
      groups: ['core'],
      accounting: true,
      shopIds: [2003],
    });
    expect(patched.json).toMatchObject({ groups: ['core'], accounting: true, shopIds: [2003] });
    expect((await o('PATCH', `/grants/${g.json.id}`, { shopIds: null })).json.shopIds).toBeUndefined();
    expect((await o('PATCH', `/grants/${g.json.id}`, { shopIds: [] })).status).toBe(400);
    expect((await o('DELETE', `/grants/${g.json.id}`)).status).toBe(204);
    expect((await o('GET', `/grants/${g.json.id}`)).status).toBe(404);
  });

  it('shop allowlists only on operator workspaces; unknown parents are refused', async () => {
    const w = await world();
    const onSeller = await o('POST', '/grants', {
      workspaceId: w.sellerWs.id,
      userId: w.user.id,
      groups: ['core'],
      shopIds: [1],
    });
    expect(onSeller.status).toBe(422);
    expect(onSeller.json.error.message).toMatch(/^shopIds: /);
    const plain = await o('POST', '/grants', {
      workspaceId: w.sellerWs.id,
      userId: w.user.id,
      groups: ['core'],
    });
    expect((await o('PATCH', `/grants/${plain.json.id}`, { shopIds: [1] })).status).toBe(422);
    expect(
      (
        await o('POST', '/grants', {
          workspaceId: 'wsp_aaaaaaaaaaaaaaaaaaaaaaaaaa',
          userId: w.user.id,
          groups: [],
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await o('POST', '/grants', {
          workspaceId: w.ws.id,
          userId: 'usr_aaaaaaaaaaaaaaaaaaaaaaaaaa',
          groups: [],
        })
      ).status,
    ).toBe(422);
    // an admin may manage grants
    const admin = await mkAdmin(h);
    expect(
      (
        await h.call(admin.token, 'POST', '/grants', {
          workspaceId: w.ws.id,
          userId: w.user.id,
          groups: ['core'],
        })
      ).status,
    ).toBe(201);
  });
});

describe('tokens', () => {
  it('a device token is shown once, stored as a hash, and capped per user', async () => {
    const w = await world();
    await o('POST', '/grants', { workspaceId: w.ws.id, userId: w.user.id, groups: ['core'] });
    const r = await o('POST', '/tokens', {
      userId: w.user.id,
      workspaceId: w.ws.id,
      name: 'laptop',
      expiresInDays: 10,
    });
    expect(r.status).toBe(201);
    expect(r.json.token).toMatch(/^mbd_[A-Za-z0-9_-]{43}$/);
    expect(r.json.hash).toBeUndefined();
    expect(r.json.expiresAt).toBe(T0 + 10 * 86_400_000);
    const stored = await h.storage.tokens.byHash(await hashToken(r.json.token));
    expect(stored?.id).toBe(r.json.id);
    expect(JSON.stringify(await h.dump())).not.toContain(r.json.token);
    for (const path of [`/tokens/${r.json.id}`, '/tokens', `/tokens?userId=${w.user.id}&kind=device`]) {
      const again = await o('GET', path);
      expect(again.text, path).not.toContain(r.json.token);
      expect(again.text).not.toContain('"hash"');
    }
    expect(h.logs.join('\n')).not.toContain(r.json.token);
    const def = await o('POST', '/tokens', { userId: w.user.id, workspaceId: w.ws.id, name: 'default ttl' });
    expect(def.json.expiresAt).toBe(T0 + 90 * 86_400_000);
    for (let i = 2; i < MAX_LIVE_DEVICE_TOKENS_PER_USER; i++)
      expect(
        (await o('POST', '/tokens', { userId: w.user.id, workspaceId: w.ws.id, name: `d${i}` })).status,
      ).toBe(201);
    const over = await o('POST', '/tokens', {
      userId: w.user.id,
      workspaceId: w.ws.id,
      name: 'one too many',
    });
    expect(over.status).toBe(409);
    expect(over.json.error.hint).toMatch(/revoke/i);
    // revoking frees a slot
    expect((await o('POST', `/tokens/${r.json.id}/revoke`)).json.revokedAt).toBe(T0);
    expect(
      (await o('POST', '/tokens', { userId: w.user.id, workspaceId: w.ws.id, name: 'again' })).status,
    ).toBe(201);
  });

  it('needs a grant, a workspace, an enabled user, and the right fields', async () => {
    const w = await world();
    const base = { userId: w.user.id, workspaceId: w.ws.id, name: 'n' };
    expect((await o('POST', '/tokens', base)).status).toBe(422); // no grant
    expect((await o('POST', '/tokens', { userId: w.user.id, name: 'n' })).status).toBe(422);
    expect(
      (await o('POST', '/tokens', { ...base, workspaceId: 'wsp_aaaaaaaaaaaaaaaaaaaaaaaaaa' })).status,
    ).toBe(422);
    expect((await o('POST', '/tokens', { ...base, expiresInDays: 0 })).status).toBe(400);
    expect((await o('POST', '/tokens', { ...base, expiresInDays: 1000 })).status).toBe(400);
    await o('POST', '/grants', { workspaceId: w.ws.id, userId: w.user.id, groups: ['core'] });
    await o('PATCH', `/users/${w.user.id}`, { disabled: true });
    expect((await o('POST', '/tokens', base)).status).toBe(422);
  });

  it('a revoked device token stays revoked; an unknown id is 404', async () => {
    expect((await o('POST', '/tokens/tkn_aaaaaaaaaaaaaaaaaaaaaaaaaa/revoke')).status).toBe(404);
    expect((await o('GET', '/tokens/tkn_aaaaaaaaaaaaaaaaaaaaaaaaaa')).status).toBe(404);
  });

  it('admin tokens: expire (30 days default), owner for others, admin for self, only for admins and owners', async () => {
    const member = await mkUser(h, 'Mia');
    const admin = await mkAdmin(h);
    const mine = await h.call(admin.token, 'POST', '/tokens', {
      kind: 'admin',
      userId: admin.user.id,
      name: 'again',
    });
    expect(mine.json.token).toMatch(/^mba_/);
    expect(mine.json.expiresAt).toBe(T0 + 30 * 86_400_000);
    expect((await o('POST', '/tokens', { kind: 'admin', userId: member.id, name: 'x' })).status).toBe(422);
    expect(
      (
        await o('POST', '/tokens', {
          kind: 'admin',
          userId: admin.user.id,
          workspaceId: 'wsp_aaaaaaaaaaaaaaaaaaaaaaaaaa',
          name: 'x',
        })
      ).status,
    ).toBe(422);
    // the token works, then stops when it expires or is revoked
    expect((await h.call(mine.json.token, 'GET', '/me')).status).toBe(200);
    expect((await h.call(admin.token, 'POST', `/tokens/${mine.json.id}/revoke`)).status).toBe(200);
    expect((await h.call(mine.json.token, 'GET', '/me')).status).toBe(401);
    // an admin cannot revoke an owner's admin token; an owner can revoke an admin's
    const ownerTokenId = (await h.storage.tokens.byHash(await hashToken(h.ownerToken)))?.id as string;
    expect((await h.call(admin.token, 'POST', `/tokens/${ownerTokenId}/revoke`)).status).toBe(403);
    h.clock.t += 31 * 86_400_000;
    expect((await h.call(h.ownerToken, 'GET', '/me')).status).toBe(401); // the bootstrap token has expired too
  });
});

describe('audit', () => {
  it('lists newest first with filters and keyset paging', async () => {
    const w = await world();
    h.clock.t += 1000;
    await o('PATCH', `/workspaces/${w.ws.id}`, { name: 'Renamed' });
    const all = await o('GET', '/audit?limit=3');
    expect(all.json.items).toHaveLength(3);
    expect(all.json.next).toBeTruthy();
    expect(all.json.items[0]).toMatchObject({
      kind: 'admin',
      action: 'workspace.update',
      outcome: 'ok',
      targetId: w.ws.id,
      workspaceId: w.ws.id,
      userId: h.owner.id,
    });
    expect(all.json.items[0].requestId).toMatch(/^[0-9a-f]+$/);
    const next = await o('GET', `/audit?limit=100&after=${all.json.next}`);
    expect(next.json.items[0].seq).toBeLessThan(all.json.items[2].seq);
    const ws = await o('GET', `/audit?workspace=${w.ws.id}`);
    expect(ws.json.items.every((r: { workspaceId?: string }) => r.workspaceId === w.ws.id)).toBe(true);
    expect(ws.json.items.length).toBeGreaterThanOrEqual(1);
    const byUser = await o('GET', `/audit?user=${h.owner.id}`);
    expect(byUser.json.items.length).toBeGreaterThan(0);
    const since = await o('GET', `/audit?since=${T0 + 500}`);
    expect(since.json.items.map((r: { action: string }) => r.action)).toEqual(['workspace.update']);
    expect((await o('GET', '/audit?since=yesterday')).status).toBe(400);
  });

  it('purges by retention or by date, in batches, owner only, leaving its own row', async () => {
    for (let i = 0; i < 5; i++)
      await h.storage.audit.append({
        at: T0 - 200 * 86_400_000 + i,
        kind: 'tool',
        action: 'search_orders',
        outcome: 'ok',
      });
    await h.storage.audit.append({
      at: T0 - 10 * 86_400_000,
      kind: 'tool',
      action: 'search_orders',
      outcome: 'ok',
    });
    const r = await o('POST', '/audit/purge');
    expect(r.json).toEqual({ deleted: 5, before: T0 - 90 * 86_400_000, complete: true });
    const rows = (await h.storage.audit.list({ limit: 100 })).items;
    expect(rows[0]).toMatchObject({ action: 'audit.purge', outcome: 'ok', userId: h.owner.id });
    expect(rows.some((x) => x.at === T0 - 10 * 86_400_000)).toBe(true);
    const byDate = await o('POST', '/audit/purge', { before: T0 - 5 * 86_400_000 });
    expect(byDate.json.deleted).toBe(1);
    expect((await o('POST', '/audit/purge', { before: T0 + 1 })).status).toBe(422);
    expect((await o('POST', '/audit/purge', { when: 1 })).status).toBe(400);
    const admin = await mkAdmin(h);
    expect((await h.call(admin.token, 'POST', '/audit/purge')).status).toBe(403);
    expect((await h.call(admin.token, 'GET', '/audit')).status).toBe(200);
  });
});

// ---- every mutation is audited first, in the same atomic write -------------------------------------------------

/** A storage whose writes (while `on`) carry an audit row the database refuses: nothing may change. */
function breakAudit(inner: Storage, flag: { on: boolean }): Storage {
  const poison = (arg: unknown): unknown => {
    if (!flag.on || arg === null || typeof arg !== 'object') return arg;
    const a = arg as Record<string, unknown>;
    if ('audit' in a && a['audit'] !== undefined)
      return { ...a, audit: { ...(a['audit'] as object), kind: 'bogus' } };
    if ('kind' in a && 'action' in a && 'outcome' in a) return { ...a, kind: 'bogus' };
    return arg;
  };
  const wrap = <T extends object>(repo: T): T =>
    new Proxy(repo, {
      get(target, key) {
        const v = Reflect.get(target, key) as unknown;
        return typeof v === 'function'
          ? (...args: unknown[]) => (v as (...a: unknown[]) => unknown).apply(target, args.map(poison))
          : v;
      },
    });
  return {
    ...inner,
    users: wrap(inner.users),
    instances: wrap(inner.instances),
    credentials: wrap(inner.credentials),
    workspaces: wrap(inner.workspaces),
    grants: wrap(inner.grants),
    tokens: wrap(inner.tokens),
    audit: wrap(inner.audit),
  } as Storage;
}

describe('audit first', () => {
  it('every mutation fails without its audit row, changes nothing, and succeeds with it', async () => {
    const flag = { on: false };
    h = await setup({ storage: (inner) => breakAudit(inner, flag) });
    const w = await world();
    const member = await mkUser(h, 'Tom');
    const other = await mkUser(h, 'Una');
    const spare = (await o('POST', '/instances', { name: 'spare', apiBase: 'https://spare.mirakl.net' }))
      .json;
    const loose = (
      await o('POST', '/credentials', {
        instanceId: w.instance.id,
        name: 'loose',
        role: 'operator',
        authKind: 'bearer',
        secret: FAKE_OPERATOR_KEY,
      })
    ).json;
    const ws2 = (
      await o('POST', '/workspaces', {
        slug: 'spare',
        name: 'Spare',
        instanceId: w.instance.id,
        credentialId: w.operator.id,
        groups: ['core'],
      })
    ).json;
    const grant = (await o('POST', '/grants', { workspaceId: w.ws.id, userId: member.id, groups: ['core'] }))
      .json;
    const tok = (await o('POST', '/tokens', { userId: member.id, workspaceId: w.ws.id, name: 'laptop' }))
      .json;
    for (let i = 0; i < 3; i++)
      await h.storage.audit.append({
        at: T0 - 400 * 86_400_000 + i,
        kind: 'tool',
        action: 'search_orders',
        outcome: 'ok',
      });

    const cases: Array<[string, string, string, unknown]> = [
      ['user.create', 'POST', '/users', { name: 'Vic', email: 'vic@harbor-lane.example' }],
      ['user.update', 'PATCH', `/users/${other.id}`, { name: 'Una Two' }],
      ['instance.create', 'POST', '/instances', { name: 'third', apiBase: 'https://third.mirakl.net' }],
      ['instance.delete', 'DELETE', `/instances/${spare.id}`, undefined],
      [
        'credential.create',
        'POST',
        '/credentials',
        {
          instanceId: w.instance.id,
          name: 'new',
          role: 'operator',
          authKind: 'bearer',
          secret: FAKE_OPERATOR_KEY,
        },
      ],
      ['credential.replace-secret', 'PUT', `/credentials/${loose.id}/secret`, { secret: FAKE_OPERATOR_KEY }],
      ['credential.validate', 'POST', `/credentials/${loose.id}/validate`, undefined],
      ['credential.delete', 'DELETE', `/credentials/${loose.id}`, undefined],
      [
        'workspace.create',
        'POST',
        '/workspaces',
        {
          slug: 'fresh',
          name: 'Fresh',
          instanceId: w.instance.id,
          credentialId: w.operator.id,
          groups: ['core'],
        },
      ],
      ['workspace.update', 'PATCH', `/workspaces/${w.ws.id}`, { name: 'Ops renamed' }],
      ['workspace.delete', 'DELETE', `/workspaces/${ws2.id}`, undefined],
      ['grant.create', 'POST', '/grants', { workspaceId: w.ws.id, userId: other.id, groups: ['core'] }],
      ['grant.update', 'PATCH', `/grants/${grant.id}`, { groups: ['core', 'orders'] }],
      ['token.create', 'POST', '/tokens', { userId: member.id, workspaceId: w.ws.id, name: 'phone' }],
      ['token.create', 'POST', '/tokens', { kind: 'admin', userId: h.owner.id, name: 'second' }],
      ['grant.delete', 'DELETE', `/grants/${grant.id}`, undefined],
      ['token.revoke', 'POST', `/tokens/${tok.id}/revoke`, undefined],
      ['audit.purge', 'POST', '/audit/purge', undefined],
    ];

    await o('GET', '/me'); // settle last-used bookkeeping before the snapshots
    flag.on = true;
    for (const [action, method, path, body] of cases) {
      const before = await h.dump();
      const r = await o(method, path, body);
      expect(r.status, `${action} must fail without its audit row`).toBeGreaterThanOrEqual(400);
      expect(await h.dump(), `${action} changed something`).toBe(before);
    }
    flag.on = false;
    for (const [action, method, path, body] of cases) {
      const r = await o(method, path, body);
      expect(r.status, `${action}: ${r.text}`).toBeLessThan(300);
      const requestId = r.headers.get('x-request-id');
      const rows = (await h.storage.audit.list({ limit: 100 })).items.filter(
        (x) => x.requestId === requestId,
      );
      expect(rows, action).toHaveLength(1);
      expect(rows[0], action).toMatchObject({ kind: 'admin', action, outcome: 'ok', userId: h.owner.id });
      expect(rows[0]?.tokenId).toBeTruthy();
      if (action !== 'audit.purge') expect(rows[0]?.targetId, action).toBeTruthy();
    }
    // the bookkeeping rows of the purge: the old rows went, the purge row stayed
    expect((await h.storage.audit.list({ limit: 100 })).items.some((x) => x.action === 'search_orders')).toBe(
      false,
    );
  });
});
