// SPDX-License-Identifier: Apache-2.0
import { hashToken, newToken } from '@mirakl-bridge/auth';
import { describe, expect, it } from 'vitest';
import { harness, rpc, textOf } from './helpers.ts';

const rates = (over: { perUserPerMinute?: number; perDevicePerMinute?: number }) => ({
  rateLimits: {
    perUserPerMinute: 1000,
    perDevicePerMinute: 1000,
    perAdminPerMinute: 100,
    authFailuresPerMinute: 5,
    ...over,
  },
});

describe('per-device and per-person limits', () => {
  it('refuses the request over the device limit with 429, Retry-After and the limit named', async () => {
    const h = await harness({ config: rates({ perDevicePerMinute: 2 }) });
    const s = await h.seed();
    const call = () => h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'));
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
    const refused = await call();
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('60');
    const body = (await refused.json()).error;
    expect(body).toMatchObject({ code: 'MB_RATE_LIMITED', limit: 'device', retryAfterSeconds: 60 });
    expect(body.message).toContain('device');
    h.clock.advance(30_000);
    expect((await call()).headers.get('retry-after')).toBe('30');
    h.clock.advance(31_000);
    expect((await call()).status).toBe(200);
  });

  it('counts a person across their devices', async () => {
    const h = await harness({ config: rates({ perUserPerMinute: 3 }) });
    const s = await h.seed();
    const second = newToken('device');
    await h.storage.tokens.create(
      {
        kind: 'device',
        userId: s.userId,
        workspaceId: s.workspace.id,
        name: 'phone',
        hash: await hashToken(second),
      },
      h.clock.now(),
    );
    const path = `/w/${s.slug}/mcp`;
    expect((await h.mcp(path, s.token, rpc('ping'))).status).toBe(200);
    expect((await h.mcp(path, second, rpc('ping'))).status).toBe(200);
    expect((await h.mcp(path, s.token, rpc('ping'))).status).toBe(200);
    const refused = await h.mcp(path, second, rpc('ping'));
    expect(refused.status).toBe(429);
    const body = (await refused.json()).error;
    expect(body.limit).toBe('person');
    expect(body.message).toContain('across all your devices');
  });

  it('keeps one person from using up another person’s allowance', async () => {
    const h = await harness({ config: rates({ perUserPerMinute: 1 }) });
    const a = await h.seed({ slug: 'harbor-lane' });
    const b = await h.seed({ slug: 'pine-shop' });
    expect((await h.mcp('/w/harbor-lane/mcp', a.token, rpc('ping'))).status).toBe(200);
    expect((await h.mcp('/w/harbor-lane/mcp', a.token, rpc('ping'))).status).toBe(429);
    expect((await h.mcp('/w/pine-shop/mcp', b.token, rpc('ping'))).status).toBe(200);
  });

  it('writes one audit row per token and minute for refusals, not one per request', async () => {
    const h = await harness({ config: rates({ perDevicePerMinute: 1 }) });
    const s = await h.seed();
    for (let i = 0; i < 6; i++) await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'));
    const rows = (await h.storage.audit.list()).items;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'auth',
      action: 'rate.refused',
      outcome: 'refused',
      tokenId: s.tokenId,
    });
  });
});

describe('storage failures fail closed', () => {
  it('serves nothing when the limit store fails at the HTTP layer', async () => {
    const h = await harness();
    const s = await h.seed();
    const limits = h.storage.limits as { hit: unknown };
    limits.hit = async () => {
      throw new Error('disk gone');
    };
    const res = await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'));
    expect(res.status).toBe(503);
    expect(JSON.parse(await res.text()).error.code).toBe('MB_SERVER_BUSY');
    expect(h.logs.join('\n')).toContain('limit store unavailable');
  });

  it('refuses the upstream request with MB_RATE_LIMITED when the shared gate cannot reach storage', async () => {
    const h = await harness();
    const s = await h.seed();
    const client = await h.connect(s, 'legacy');
    const limits = h.storage.limits as { acquire: unknown };
    limits.acquire = async () => {
      throw new Error('disk gone');
    };
    const before = h.fake.apiRequests.length;
    const r = (await client.callTool({ name: 'whoami', arguments: {} })) as { isError?: boolean };
    expect(textOf(r) + JSON.stringify(r)).toContain('MB_RATE_LIMITED');
    expect(h.fake.apiRequests.length).toBe(before);
    expect(textOf(r)).not.toContain('disk gone');
  });
});
