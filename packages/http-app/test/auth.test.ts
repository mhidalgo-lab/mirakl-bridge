// SPDX-License-Identifier: Apache-2.0
import { hashToken, newToken } from '@mirakl-bridge/auth';
import { describe, expect, it } from 'vitest';
import { harness, rpc } from './helpers.ts';

const LIST = rpc('tools/list');

async function snapshot(
  res: Response,
): Promise<{ status: number; headers: [string, string][]; body: string }> {
  const headers = [...res.headers.entries()]
    .filter(([k]) => k !== 'date')
    .sort(([a], [b]) => a.localeCompare(b));
  return { status: res.status, headers, body: await res.text() };
}

describe('every authentication refusal is the same 401', () => {
  it('whatever the reason', async () => {
    const h = await harness({
      config: {
        rateLimits: {
          perUserPerMinute: 1000,
          perDevicePerMinute: 1000,
          perAdminPerMinute: 1,
          authFailuresPerMinute: 1000,
        },
      },
    });
    const a = await h.seed({ slug: 'harbor-lane' });
    const b = await h.seed({ slug: 'pine-shop' });
    const revoked = await h.seed({ slug: 'revoked-ws' });
    await h.storage.tokens.revoke(revoked.tokenId, h.clock.now());
    const expired = await h.seed({ slug: 'expired-ws' });
    const shortLived = newToken('device');
    await h.storage.tokens.create(
      {
        kind: 'device',
        userId: expired.userId,
        workspaceId: expired.workspace.id,
        name: 'short',
        hash: await hashToken(shortLived),
        expiresAt: h.clock.now() + 1000,
      },
      h.clock.now(),
    );
    h.clock.advance(5000);
    const disabled = await h.seed({ slug: 'disabled-ws' });
    await h.storage.users.update(disabled.userId, { disabledAt: h.clock.now() });
    const ungranted = await h.seed({ slug: 'ungranted-ws' });
    await h.storage.grants.delete(ungranted.grantId, h.clock.now());
    const adminToken = newToken('admin');
    await h.storage.tokens.create(
      { kind: 'admin', userId: a.userId, name: 'cli', hash: await hashToken(adminToken) },
      h.clock.now(),
    );

    const cases: Array<[string, string, Record<string, string>]> = [
      ['no header', 'harbor-lane', {}],
      ['wrong scheme', 'harbor-lane', { authorization: `Basic ${a.token}` }],
      ['empty bearer', 'harbor-lane', { authorization: 'Bearer ' }],
      ['garbage', 'harbor-lane', { authorization: 'Bearer not-a-token' }],
      ['right shape, unknown', 'harbor-lane', { authorization: `Bearer ${newToken('device')}` }],
      ['revoked', 'revoked-ws', { authorization: `Bearer ${revoked.token}` }],
      ['expired', 'expired-ws', { authorization: `Bearer ${shortLived}` }],
      ['other workspace', 'pine-shop', { authorization: `Bearer ${a.token}` }],
      ['unknown workspace', 'nowhere', { authorization: `Bearer ${a.token}` }],
      ['malformed slug', 'Not_A_Slug', { authorization: `Bearer ${a.token}` }],
      ['disabled user', 'disabled-ws', { authorization: `Bearer ${disabled.token}` }],
      ['no grant', 'ungranted-ws', { authorization: `Bearer ${ungranted.token}` }],
      ['admin token', 'harbor-lane', { authorization: `Bearer ${adminToken}` }],
    ];
    void b;
    const results = [];
    for (const [, slug, headers] of cases) {
      const res = await h.request(`/w/${slug}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...headers,
        },
        body: JSON.stringify(LIST),
      });
      results.push(await snapshot(res));
    }
    const first = results[0];
    expect(first?.status).toBe(401);
    expect(first?.headers).toContainEqual(['www-authenticate', 'Bearer']);
    for (const [i, r] of results.entries()) expect(r, cases[i]?.[0]).toEqual(first);
    const text = JSON.stringify(results);
    expect(text).not.toContain(a.token);
    expect(JSON.parse(first?.body ?? '{}').error.code).toBe('MB_UNAUTHENTICATED');
  });
});

describe('refusals are audited and limited', () => {
  it('writes an auth audit row without token text, hash or reason, and logs the client address', async () => {
    const h = await harness({ clientAddress: () => '203.0.113.7' });
    const s = await h.seed();
    const bad = newToken('device');
    await h.mcp(`/w/${s.slug}/mcp`, bad, LIST);
    const rows = (await h.storage.audit.list()).items;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'auth',
      action: 'token.refused',
      outcome: 'refused',
      errorCode: 'MB_UNAUTHENTICATED',
    });
    const dump = JSON.stringify(rows) + h.logs.join('\n');
    expect(dump).not.toContain(bad);
    expect(dump).not.toContain(await hashToken(bad));
    expect(h.logs.join('\n')).toContain('203.0.113.7');
  });

  it('blocks an address after too many failures, even for a valid token, until the window ends', async () => {
    const h = await harness({ clientAddress: () => '203.0.113.7' });
    const s = await h.seed();
    for (let i = 0; i < 6; i++) await h.mcp(`/w/${s.slug}/mcp`, newToken('device'), LIST);
    const blocked = await h.mcp(`/w/${s.slug}/mcp`, s.token, LIST);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await blocked.json()).error.code).toBe('MB_RATE_LIMITED');
    // Refusals past the limit write no further audit rows.
    expect((await h.storage.audit.list()).items.length).toBeLessThanOrEqual(5);
    h.clock.advance(61_000);
    expect((await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'))).status).not.toBe(429);
  });

  it('without a client address, refusals still answer 401 but audit rows are throttled', async () => {
    const h = await harness();
    const s = await h.seed();
    for (let i = 0; i < 20; i++)
      expect((await h.mcp(`/w/${s.slug}/mcp`, newToken('device'), LIST)).status).toBe(401);
    // One `token.refused` row per minute for the whole route, not one per failure.
    expect((await h.storage.audit.list()).items.length).toBe(1);
    expect((await h.mcp(`/w/${s.slug}/mcp`, s.token, LIST)).status).toBe(200);
  });
});

describe('token use', () => {
  it('touches a token at most once a minute and never fails the request on a storage error', async () => {
    const h = await harness();
    const s = await h.seed();
    const touches: number[] = [];
    const real = h.storage.tokens.touch.bind(h.storage.tokens);
    (h.storage.tokens as { touch: unknown }).touch = async (id: string, now: number) => {
      touches.push(now);
      return real(id, now);
    };
    await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'));
    await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'));
    expect(touches).toHaveLength(1);
    expect((await h.storage.tokens.get(s.tokenId))?.lastUsedAt).toBe(touches[0]);
    h.clock.advance(61_000);
    (h.storage.tokens as { touch: unknown }).touch = async () => {
      throw new Error('disk gone');
    };
    const res = await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'));
    expect(res.status).toBe(200);
  });
});
