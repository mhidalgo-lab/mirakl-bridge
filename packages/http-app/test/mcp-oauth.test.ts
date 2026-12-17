// SPDX-License-Identifier: Apache-2.0
// OAuth access tokens on the MCP endpoints (ADR-0023, P5-02): accepted like device tokens, bound to the workspace of
// the URL, refused with the one 401 otherwise, and challenged with WWW-Authenticate while OAuth is served.
import { hashToken, newOAuthSecret, wwwAuthenticate } from '@mirakl-bridge/auth';
import { describe, expect, it } from 'vitest';
import { FAKE_OPERATOR_KEY } from '../../core/test/harness/index.ts';
import { harness, PUBLIC_URL, rpc, type Seeded } from './helpers.ts';
import { panel } from './panel-harness.ts';

const HOUR = 3_600_000;
const OAUTH = { enabled: true, clientHosts: [] };
const WHOAMI = rpc('tools/call', { name: 'whoami', arguments: { probe: false } });
const PASS = 'x-mirakl-authorization';

type Env = Awaited<ReturnType<typeof panel>>;

async function servedPanel(over: { passThrough?: boolean } = {}): Promise<Env> {
  return panel({ config: { oauth: OAUTH, ...over } });
}

/** Consent and code redemption straight through storage: a device and one access/refresh pair of it. */
async function connectOAuth(
  h: Env,
  s: Seeded,
  clientId = 'https://client.example.test/meta.json',
  accessTtl = HOUR,
) {
  const now = h.clock.now();
  const client = await h.storage.oauth.clients.upsertCimd(
    {
      clientId,
      name: 'Harbor Agent',
      redirectUris: ['https://client.example.test/cb'],
      authMethod: 'none',
      fetchedAt: now,
      staleAt: now + 86_400_000,
    },
    now,
  );
  const code = newOAuthSecret('code');
  const { device } = await h.storage.oauth.consent(
    {
      userId: s.userId,
      workspaceId: s.workspace.id,
      clientRowId: client.id,
      deviceName: 'Harbor Agent',
      deviceHash: await hashToken(`device-${Math.random()}`),
      deviceExpiresAt: now + 90 * 86_400_000,
      maxLiveDevices: 10,
      code: {
        hash: await hashToken(code),
        redirectUri: 'https://client.example.test/cb',
        resource: `${PUBLIC_URL}/w/${s.slug}/mcp`,
        codeChallenge: 'a'.repeat(43),
        expiresAt: now + 300_000,
      },
    },
    now,
  );
  const pair = async (ttl = accessTtl) => {
    const access = newOAuthSecret('access');
    const refresh = newOAuthSecret('refresh');
    return {
      access,
      refresh,
      hashes: {
        accessHash: await hashToken(access),
        accessExpiresAt: now + ttl,
        refreshHash: await hashToken(refresh),
        refreshExpiresAt: now + 30 * 86_400_000,
      },
    };
  };
  const first = await pair();
  const r = await h.storage.oauth.redeemCode(await hashToken(code), client.id, first.hashes, now);
  expect(r.outcome).toBe('redeemed');
  return { device, client, code, access: first.access, refresh: first.refresh, pair };
}

const challengeOf = (res: Response) => res.headers.get('www-authenticate');

describe('OAuth access tokens on the MCP endpoint', () => {
  it('serves tools/list and a tool call, audited under the device id', async () => {
    const h = await servedPanel();
    const s = await h.seed();
    const o = await connectOAuth(h, s);
    const list = await h.mcp(`/w/${s.slug}/mcp`, o.access, rpc('tools/list'));
    expect(list.status).toBe(200);
    expect(await list.text()).toContain('whoami');
    const call = await h.mcp(`/w/${s.slug}/mcp`, o.access, WHOAMI);
    expect(call.status).toBe(200);
    expect(await call.text()).toContain(s.slug);
    const rows = (await h.storage.audit.list()).items.filter((r) => r.kind === 'tool');
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.tokenId).toBe(o.device.id);
    expect((await h.storage.tokens.get(o.device.id))?.lastUsedAt).toBe(h.clock.now());
  });

  it('works through a real MCP client', async () => {
    const h = await servedPanel();
    const s = await h.seed();
    const o = await connectOAuth(h, s);
    const client = await h.connect({ ...s, token: o.access }, 'legacy');
    const res = await client.callTool({ name: 'whoami', arguments: { probe: false } });
    expect(JSON.stringify(res)).toContain(s.slug);
  });

  it('is bound to the workspace of the URL (audience): another workspace answers the unknown-token 401', async () => {
    const h = await servedPanel();
    const a = await h.seed({ slug: 'harbor-lane' });
    const b = await h.seed({ slug: 'pine-shop' });
    const o = await connectOAuth(h, a);
    const other = await h.mcp(`/w/${b.slug}/mcp`, o.access, WHOAMI);
    const unknown = await h.mcp(`/w/${b.slug}/mcp`, newOAuthSecret('access'), WHOAMI);
    expect(other.status).toBe(401);
    expect(challengeOf(other)).toBe(challengeOf(unknown));
    expect(await other.text()).toBe(await unknown.text());
    // And the device token of that workspace's own user cannot be replayed as the OAuth token of another.
    expect((await h.mcp(`/w/${a.slug}/mcp`, o.access, WHOAMI)).status).toBe(200);
  });

  it('refuses an expired access token', async () => {
    const h = await servedPanel();
    const s = await h.seed();
    const o = await connectOAuth(h, s, undefined, 1000);
    expect((await h.mcp(`/w/${s.slug}/mcp`, o.access, WHOAMI)).status).toBe(200);
    h.clock.advance(1001);
    expect((await h.mcp(`/w/${s.slug}/mcp`, o.access, WHOAMI)).status).toBe(401);
  });

  it('refuses after the user is disabled', async () => {
    const h = await servedPanel();
    const s = await h.seed();
    const o = await connectOAuth(h, s);
    expect((await h.mcp(`/w/${s.slug}/mcp`, o.access, WHOAMI)).status).toBe(200);
    await h.storage.users.update(s.userId, { disabledAt: h.clock.now() });
    expect((await h.mcp(`/w/${s.slug}/mcp`, o.access, WHOAMI)).status).toBe(401);
  });

  it('refuses after the device is revoked', async () => {
    const h = await servedPanel();
    const s = await h.seed();
    const o = await connectOAuth(h, s);
    await h.storage.tokens.revoke(o.device.id, h.clock.now());
    expect((await h.mcp(`/w/${s.slug}/mcp`, o.access, WHOAMI)).status).toBe(401);
  });

  it('refuses after the grant is deleted', async () => {
    const h = await servedPanel();
    const s = await h.seed();
    const o = await connectOAuth(h, s);
    await h.storage.grants.delete(s.grantId, h.clock.now());
    expect((await h.mcp(`/w/${s.slug}/mcp`, o.access, WHOAMI)).status).toBe(401);
  });

  it('refuses refresh tokens, codes and client secrets presented as bearer', async () => {
    const h = await servedPanel();
    const s = await h.seed();
    const o = await connectOAuth(h, s);
    const unknown = await (await h.mcp(`/w/${s.slug}/mcp`, 'mbd_nope', WHOAMI)).text();
    for (const t of [o.refresh, o.code, newOAuthSecret('client_secret')]) {
      const res = await h.mcp(`/w/${s.slug}/mcp`, t, WHOAMI);
      expect(res.status).toBe(401);
      expect(await res.text()).toBe(unknown);
    }
  });

  it('refuses mbo_ tokens while OAuth is not served', async () => {
    const off = await panel({ config: { oauth: { enabled: false, clientHosts: [] } } });
    const s = await off.seed();
    // Created while served-by-storage (storage does not care); the route must still refuse it.
    const o = await connectOAuth(off, s);
    const res = await off.mcp(`/w/${s.slug}/mcp`, o.access, WHOAMI);
    expect(res.status).toBe(401);
    expect(challengeOf(res)).toBe('Bearer');
    // No provider configured at all.
    const bare = await harness({ config: { oauth: OAUTH } });
    const s2 = await bare.seed();
    const res2 = await bare.mcp(`/w/${s2.slug}/mcp`, newOAuthSecret('access'), WHOAMI);
    expect(res2.status).toBe(401);
    expect(challengeOf(res2)).toBe('Bearer');
    // Device tokens keep working in both.
    expect((await off.mcp(`/w/${s.slug}/mcp`, s.token, WHOAMI)).status).toBe(200);
  });

  it('counts the per-device rate limit across the access tokens of one device', async () => {
    const h = await panel({
      config: {
        oauth: OAUTH,
        rateLimits: {
          perUserPerMinute: 1000,
          perDevicePerMinute: 2,
          perAdminPerMinute: 100,
          authFailuresPerMinute: 5,
        },
      },
    });
    const s = await h.seed();
    const o = await connectOAuth(h, s);
    const second = await o.pair();
    // A second access token of the same device (as a refresh would issue).
    await h.storage.oauth.rotate(
      await hashToken(o.refresh),
      o.client.id,
      second.hashes,
      { sealed: 'c2VhbGVk', until: h.clock.now() + 30_000 },
      h.clock.now(),
    );
    const path = `/w/${s.slug}/mcp`;
    expect((await h.mcp(path, o.access, rpc('ping'))).status).toBe(200);
    expect((await h.mcp(path, second.access, rpc('ping'))).status).toBe(200);
    const third = await h.mcp(path, second.access, rpc('ping'));
    expect(third.status).toBe(429);
    expect((await third.json()).error.limit).toBe('device');
  });

  it('works on a pass-through workspace with the caller’s own key', async () => {
    const h = await servedPanel({ passThrough: true });
    const s = await h.seed({ mode: 'pass-through' });
    const o = await connectOAuth(h, s);
    const path = `/w/${s.slug}/mcp`;
    const ok = await h.mcp(path, o.access, WHOAMI, { [PASS]: FAKE_OPERATOR_KEY });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain(s.slug);
    const missing = await h.mcp(path, o.access, WHOAMI);
    expect(missing.status).toBe(401);
  });
});

describe('WWW-Authenticate of the MCP 401', () => {
  const origin = PUBLIC_URL;

  it('names the resource metadata, with error="invalid_token" only when a token was presented', async () => {
    const h = await servedPanel();
    const s = await h.seed();
    const path = `/w/${s.slug}/mcp`;
    const none = await h.request(path, { method: 'POST', body: '{}' });
    expect(none.status).toBe(401);
    expect(challengeOf(none)).toBe(wwwAuthenticate(origin, s.slug, { invalidToken: false }));
    expect(challengeOf(none)).toBe(
      `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/w/${s.slug}/mcp", scope="mirakl:read"`,
    );
    const presented = [`mbd_${'A'.repeat(43)}`, newOAuthSecret('access'), newOAuthSecret('refresh'), 'junk'];
    for (const t of presented) {
      const res = await h.mcp(path, t, WHOAMI);
      expect(challengeOf(res)).toBe(wwwAuthenticate(origin, s.slug, { invalidToken: true }));
      expect(challengeOf(res)).toContain('error="invalid_token"');
    }
  });

  it('is byte-identical across refusal reasons that differ only in why the token failed', async () => {
    const h = await servedPanel({ passThrough: true });
    const s = await h.seed();
    const o = await connectOAuth(h, s);
    await h.storage.tokens.revoke(o.device.id, h.clock.now());
    const path = `/w/${s.slug}/mcp`;
    const seen = new Set<string>();
    for (const t of [
      o.access,
      newOAuthSecret('access'),
      o.refresh,
      `${s.token.slice(0, -1)}${s.token.endsWith('A') ? 'B' : 'A'}`,
      'mbd_x',
    ]) {
      const res = await h.mcp(path, t, WHOAMI);
      seen.add(`${res.status}|${challengeOf(res)}|${await res.text()}`);
    }
    expect(seen.size).toBe(1);
  });

  it('omits resource_metadata for a malformed workspace name', async () => {
    const h = await servedPanel();
    const res = await h.mcp('/w/Not_A_Slug/mcp', newOAuthSecret('access'), WHOAMI);
    expect(res.status).toBe(401);
    expect(challengeOf(res)).toBe('Bearer error="invalid_token", scope="mirakl:read"');
  });

  it('is the plain Bearer challenge while OAuth is not served', async () => {
    const h = await harness();
    const s = await h.seed();
    const res = await h.mcp(`/w/${s.slug}/mcp`, 'mbd_nope', WHOAMI);
    expect(challengeOf(res)).toBe('Bearer');
    expect(challengeOf(await h.request(`/w/${s.slug}/mcp`, { method: 'POST', body: '{}' }))).toBe('Bearer');
  });
});
