// SPDX-License-Identifier: Apache-2.0
// Admin API: authentication, roles, users, paging, request hygiene.
import { hashToken, newToken } from '@mirakl-bridge/auth';
import { beforeEach, describe, expect, it } from 'vitest';
import { bootstrapOwner } from '../src/admin/index.ts';
import { type Harness, mkAdmin, mkUser, setup, T0 } from './admin-harness.ts';

let h: Harness;
beforeEach(async () => {
  h = await setup();
});

describe('authentication', () => {
  it('answers every refusal with the same 401', async () => {
    const member = await mkUser(h, 'Mia');
    const disabled = await mkAdmin(h, 'Dan');
    await h.call(h.ownerToken, 'PATCH', `/users/${disabled.user.id}`, { disabled: true });
    const revoked = await mkAdmin(h, 'Rae');
    await h.call(h.ownerToken, 'POST', `/tokens/${await tokenIdOf(revoked.token)}/revoke`);
    // a member holding an admin token (made directly in storage), and a device token
    const memberToken = newToken('admin');
    await h.storage.tokens.create(
      {
        kind: 'admin',
        userId: member.id,
        name: 'x',
        hash: await hashToken(memberToken),
        expiresAt: T0 + 1e9,
      },
      T0,
    );
    const expiredToken = newToken('admin');
    await h.storage.tokens.create(
      {
        kind: 'admin',
        userId: h.owner.id,
        name: 'old',
        hash: await hashToken(expiredToken),
        expiresAt: T0 - 1,
      },
      T0,
    );
    const attempts: Array<string | undefined> = [
      undefined,
      'garbage',
      newToken('admin'), // unknown
      newToken('device'),
      disabled.token,
      revoked.token,
      memberToken,
      expiredToken,
    ];
    const replies = [];
    for (const t of attempts) replies.push(await h.call(t, 'GET', '/me'));
    const raw = await h.app.request('/me', { headers: { authorization: 'Basic abc' } });
    replies.push({ status: raw.status, text: await raw.text(), headers: raw.headers });
    for (const r of replies) {
      expect(r.status).toBe(401);
      expect(r.text).toBe(replies[0]?.text);
      expect(r.headers.get('www-authenticate')).toBe('Bearer');
    }
    expect(JSON.parse(replies[0]?.text ?? '{}').error.code).toBe('MB_UNAUTHENTICATED');
  });

  it('GET /me shows the caller and never a token hash', async () => {
    const r = await h.call(h.ownerToken, 'GET', '/me');
    expect(r.status).toBe(200);
    expect(r.json.user).toMatchObject({ id: h.owner.id, role: 'owner', email: 'ada@harbor-lane.example' });
    expect(r.json.token.kind).toBe('admin');
    expect(r.json.token.hash).toBeUndefined();
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('rate-limits per admin token with Retry-After', async () => {
    h = await setup({
      config: {
        rateLimits: {
          perUserPerMinute: 1,
          perDevicePerMinute: 1,
          perAdminPerMinute: 3,
          authFailuresPerMinute: 5,
        },
      },
    });
    for (let i = 0; i < 3; i++) expect((await h.call(h.ownerToken, 'GET', '/me')).status).toBe(200);
    const r = await h.call(h.ownerToken, 'GET', '/me');
    expect(r.status).toBe(429);
    expect(r.json.error.code).toBe('MB_RATE_LIMITED');
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    h.clock.t += 61_000;
    expect((await h.call(h.ownerToken, 'GET', '/me')).status).toBe(200);
  });

  it('unknown routes answer a JSON 404', async () => {
    const r = await h.call(h.ownerToken, 'GET', '/nope');
    expect(r.status).toBe(404);
    expect(r.json.error.code).toBe('MB_NOT_FOUND');
  });
});

async function tokenIdOf(text: string): Promise<string> {
  const rec = await h.storage.tokens.byHash(await hashToken(text));
  return (rec as { id: string }).id;
}

describe('roles', () => {
  it('an admin manages members but not admins, owners, instances or credentials', async () => {
    const admin = await mkAdmin(h);
    const t = admin.token;
    const ok = await h.call(t, 'POST', '/users', { name: 'Cy', email: 'cy@harbor-lane.example' });
    expect(ok.status).toBe(201);
    expect(ok.json.role).toBe('member');

    const denied = [
      ['POST', '/users', { name: 'Di', email: 'di@harbor-lane.example', role: 'admin' }],
      ['POST', '/users', { name: 'Ed', email: 'ed@harbor-lane.example', role: 'owner' }],
      ['PATCH', `/users/${ok.json.id}`, { role: 'admin' }],
      ['PATCH', `/users/${h.owner.id}`, { name: 'Renamed' }],
      ['PATCH', `/users/${h.owner.id}`, { disabled: true }],
      ['POST', '/instances', { name: 'x', apiBase: 'https://harbor-lane.mirakl.net' }],
      ['DELETE', '/instances/ins_aaaaaaaaaaaaaaaaaaaaaaaaaa', undefined],
      ['POST', '/credentials', {}],
      ['PUT', '/credentials/crd_aaaaaaaaaaaaaaaaaaaaaaaaaa/secret', {}],
      ['DELETE', '/credentials/crd_aaaaaaaaaaaaaaaaaaaaaaaaaa', undefined],
      ['POST', '/audit/purge', undefined],
      ['POST', '/tokens', { kind: 'admin', userId: h.owner.id, name: 'n' }],
    ] as const;
    for (const [m, p, b] of denied) {
      const r = await h.call(t, m, p, b);
      expect(r.status, `${m} ${p}`).toBe(403);
      expect(r.json.error.code).toBe('MB_FORBIDDEN');
      expect(r.json.error.hint).toBeTruthy();
    }
    // an admin may disable a member and create an admin token for themself
    expect((await h.call(t, 'PATCH', `/users/${ok.json.id}`, { disabled: true })).status).toBe(200);
    expect(
      (await h.call(t, 'POST', '/tokens', { kind: 'admin', userId: admin.user.id, name: 'mine' })).status,
    ).toBe(201);
  });

  it('records a refused row for each refused mutation', async () => {
    const admin = await mkAdmin(h);
    await h.call(admin.token, 'POST', '/instances', { name: 'x', apiBase: 'https://harbor-lane.mirakl.net' });
    await h.call(admin.token, 'POST', '/users', { name: '', email: 'bad' });
    const rows = (await h.storage.audit.list({ limit: 100 })).items.filter((r) => r.outcome === 'refused');
    expect(rows.map((r) => [r.action, r.errorCode, r.userId])).toEqual([
      ['user.create', 'MB_INPUT_INVALID', admin.user.id],
      ['instance.create', 'MB_FORBIDDEN', admin.user.id],
    ]);
  });

  it('an owner can create admins and owners, demote admins', async () => {
    const admin = await mkUser(h, 'Ben', 'admin');
    const second = await mkUser(h, 'Sol', 'owner');
    expect((await h.call(h.ownerToken, 'PATCH', `/users/${admin.id}`, { role: 'member' })).json.role).toBe(
      'member',
    );
    expect(second.role).toBe('owner');
  });
});

describe('last owner', () => {
  it('cannot be demoted or disabled, until another owner exists', async () => {
    const demote = await h.call(h.ownerToken, 'PATCH', `/users/${h.owner.id}`, { role: 'admin' });
    expect(demote.status).toBe(409);
    expect(demote.json.error.hint).toMatch(/another user an owner/);
    expect((await h.call(h.ownerToken, 'PATCH', `/users/${h.owner.id}`, { disabled: true })).status).toBe(
      409,
    );
    const second = await mkUser(h, 'Sol', 'owner');
    const sol = await h.call(h.ownerToken, 'POST', '/tokens', {
      kind: 'admin',
      userId: second.id,
      name: 'sol',
    });
    expect(sol.status).toBe(201);
    expect((await h.call(h.ownerToken, 'PATCH', `/users/${h.owner.id}`, { role: 'admin' })).status).toBe(200);
    // now Sol is the last one
    expect((await h.call(sol.json.token, 'PATCH', `/users/${second.id}`, { disabled: true })).status).toBe(
      409,
    );
  });
});

describe('users', () => {
  it('create, get, list with keyset paging, patch', async () => {
    for (const n of ['Aa', 'Bb', 'Cc', 'Dd', 'Ee']) await mkUser(h, n);
    const p1 = await h.call(h.ownerToken, 'GET', '/users?limit=4');
    expect(p1.json.items).toHaveLength(4);
    expect(p1.json.next).toBeTruthy();
    const p2 = await h.call(h.ownerToken, 'GET', `/users?limit=4&after=${p1.json.next}`);
    expect(p2.json.items).toHaveLength(2);
    expect(p2.json.next).toBeUndefined();
    const id = [...p1.json.items, ...p2.json.items].find((u: { role: string }) => u.role === 'member').id;
    expect((await h.call(h.ownerToken, 'GET', `/users/${id}`)).json.id).toBe(id);
    const patched = await h.call(h.ownerToken, 'PATCH', `/users/${id}`, { name: 'Renamed', disabled: true });
    expect(patched.json).toMatchObject({ name: 'Renamed', disabledAt: T0 });
    expect(
      (await h.call(h.ownerToken, 'PATCH', `/users/${id}`, { disabled: false })).json.disabledAt,
    ).toBeUndefined();
  });

  it('refuses duplicates, unknown ids, and bad paging', async () => {
    await mkUser(h, 'Aa');
    const dup = await h.call(h.ownerToken, 'POST', '/users', {
      name: 'Again',
      email: 'AA@harbor-lane.example',
    });
    expect(dup.status).toBe(409);
    expect(dup.json.error.code).toBe('MB_CONFLICT');
    expect((await h.call(h.ownerToken, 'GET', '/users/usr_aaaaaaaaaaaaaaaaaaaaaaaaaa')).status).toBe(404);
    expect((await h.call(h.ownerToken, 'GET', '/users/not-an-id')).json.error.code).toBe('MB_NOT_FOUND');
    expect((await h.call(h.ownerToken, 'GET', '/users?limit=0')).status).toBe(400);
    expect((await h.call(h.ownerToken, 'GET', '/users?limit=101')).status).toBe(400);
    expect((await h.call(h.ownerToken, 'GET', '/users?after=garbage!')).status).toBe(422);
    expect((await h.call(h.ownerToken, 'GET', '/users?limit=1&limit=2')).status).toBe(400);
    expect((await h.call(h.ownerToken, 'GET', '/users?color=red')).status).toBe(400);
  });
});

describe('request hygiene', () => {
  it('requires application/json, valid JSON, no unknown keys, and a body under the cap', async () => {
    const t = h.ownerToken;
    const body = { name: 'Zed', email: 'zed@harbor-lane.example' };
    const wrongType = await h.call(t, 'POST', '/users', JSON.stringify(body), {
      headers: { 'content-type': 'text/plain' },
    });
    expect(wrongType.status).toBe(415);
    const noType = await h.app.request('/users', {
      method: 'POST',
      headers: { authorization: `Bearer ${t}` },
      body: JSON.stringify(body),
    });
    expect(noType.status).toBe(415);
    const bad = await h.call(t, 'POST', '/users', '{"name":');
    expect(bad.status).toBe(400);
    expect(bad.json.error.code).toBe('MB_INPUT_INVALID');
    const extra = await h.call(t, 'POST', '/users', { ...body, admin: true });
    expect(extra.status).toBe(400);
    expect(extra.json.error.message).toContain('"admin"');
    const wrong = await h.call(t, 'POST', '/users', { name: 'Zed', email: 123 });
    expect(wrong.json.error.message).toContain('email');
    // values are never echoed
    const echo = await h.call(t, 'POST', '/users', { name: 'Zed', email: 'not-an-email-SENTINEL-77' });
    expect(echo.status).toBe(400);
    expect(echo.text).not.toContain('SENTINEL-77');
    const big = await h.call(
      t,
      'POST',
      '/users',
      JSON.stringify({ name: 'x'.repeat(40_000), email: 'a@b.co' }),
    );
    expect(big.status).toBe(413);
    // a lying content-length does not help: the stream is capped
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(`{"name":"${'y'.repeat(40_000)}"}`));
        c.close();
      },
    });
    const lied = await h.app.request('/users', {
      method: 'POST',
      headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json', 'content-length': '10' },
      body: stream,
      // @ts-expect-error duplex is required for stream bodies on Node
      duplex: 'half',
    });
    expect(lied.status).toBe(413);
    const arr = await h.call(t, 'POST', '/users', '[]');
    expect(arr.status).toBe(400);
  });

  it('bootstrapOwner works once, and says so when an owner exists', async () => {
    await expect(
      bootstrapOwner(h.storage, { name: 'Second', email: 'second@harbor-lane.example' }, T0),
    ).rejects.toThrow(/already exists/);
    const fresh = await setup();
    const row = (await fresh.storage.audit.list({})).items.map((r) => r.action);
    expect(row).toEqual(['token.create', 'owner.bootstrap']);
    expect((await fresh.storage.users.get(fresh.owner.id))?.role).toBe('owner');
    await expect(bootstrapOwner((await setup()).storage, { name: '', email: 'x' }, T0)).rejects.toThrow();
  });
});
