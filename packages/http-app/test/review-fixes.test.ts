// SPDX-License-Identifier: Apache-2.0
// Review and audit fixes of the MCP route: JSON-RPC batches, fair share per user, the request time limit reaching the
// upstream call, anonymous refusals and client addresses.
import { hashToken, newToken } from '@mirakl-bridge/auth';
import { describe, expect, it } from 'vitest';
import { clientBucket } from '../src/security.ts';
import { harness, PUBLIC_URL, rpc } from './helpers.ts';

const callTool = (name: string, args: Record<string, unknown> = {}, id = 1) =>
  rpc('tools/call', { name, arguments: args }, id);

describe('JSON-RPC batches are refused', () => {
  it('answers 400 MB_INPUT_INVALID for an array body and runs none of its calls', async () => {
    const h = await harness();
    const s = await h.seed();
    const batch = Array.from({ length: 100 }, (_, i) => callTool('list_shops', {}, i + 1));
    const res = await h.mcp(`/w/${s.slug}/mcp`, s.token, batch);
    expect(res.status).toBe(400);
    const body = (await res.json()).error;
    expect(body.code).toBe('MB_INPUT_INVALID');
    expect(body.message).toContain('one JSON-RPC message per request');
    expect(h.fake.apiRequests).toHaveLength(0);
    expect((await h.storage.audit.list()).items.filter((r) => r.kind === 'tool')).toHaveLength(0);
  });

  it('refuses a one-element array too, and still serves a single message', async () => {
    const h = await harness();
    const s = await h.seed();
    expect((await h.mcp(`/w/${s.slug}/mcp`, s.token, [rpc('ping')])).status).toBe(400);
    expect((await h.mcp(`/w/${s.slug}/mcp`, s.token, [])).status).toBe(400);
    expect((await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'))).status).toBe(200);
  });

  it('is counted by the per-device limit like any request, and unauthenticated callers still get the 401', async () => {
    const h = await harness({
      config: {
        rateLimits: {
          perUserPerMinute: 1000,
          perDevicePerMinute: 2,
          perAdminPerMinute: 100,
          authFailuresPerMinute: 5,
        },
      },
    });
    const s = await h.seed();
    const batch = [rpc('ping'), rpc('ping', {}, 2)];
    expect((await h.mcp(`/w/${s.slug}/mcp`, newToken('device'), batch)).status).toBe(401);
    expect((await h.mcp(`/w/${s.slug}/mcp`, s.token, batch)).status).toBe(400);
    expect((await h.mcp(`/w/${s.slug}/mcp`, s.token, batch)).status).toBe(400);
    expect((await h.mcp(`/w/${s.slug}/mcp`, s.token, batch)).status).toBe(429);
  });
});

describe('a body that is not plain JSON never reaches the SDK', () => {
  // The SDK decodes and parses a body again, more leniently than JSON.parse (it drops a byte-order mark): a body our
  // own checks could not read must therefore be refused, not handed over.
  const post = (h: Awaited<ReturnType<typeof harness>>, slug: string, token: string, body: string) =>
    h.app.request(`${PUBLIC_URL}/w/${slug}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body,
    });

  // Reading the body drops the first marks, so a batch behind a few of them meets the batch refusal and one behind
  // more meets the parse error: refused either way.
  it.each([1, 2, 3, 4, 5])(
    'refuses a batch behind %i byte-order marks and runs none of it',
    async (marks) => {
      const h = await harness();
      const s = await h.seed();
      const batch = Array.from({ length: 5 }, (_, i) => callTool('list_shops', {}, i + 1));
      const res = await post(h, s.slug, s.token, '\uFEFF'.repeat(marks) + JSON.stringify(batch));
      expect(res.status).toBe(400);
      expect(['MB_INPUT_INVALID', -32700]).toContain((await res.json()).error.code);
      expect(h.fake.apiRequests).toHaveLength(0);
      expect((await h.storage.audit.list()).items.filter((r) => r.kind === 'tool')).toHaveLength(0);
    },
  );

  it.each([3, 4, 5])('refuses a single call behind %i byte-order marks', async (marks) => {
    const h = await harness();
    const s = await h.seed();
    const res = await post(
      h,
      s.slug,
      s.token,
      '\uFEFF'.repeat(marks) + JSON.stringify(callTool('list_shops')),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe(-32700);
    expect(h.fake.apiRequests).toHaveLength(0);
  });

  it.each(['', '{', 'not json'])('answers the JSON-RPC parse error for %j', async (body) => {
    const h = await harness();
    const s = await h.seed();
    const res = await post(h, s.slug, s.token, body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32700 } });
  });
});

describe('fair share of a credential window per person', () => {
  it('stops one person at half the window while a teammate keeps working', async () => {
    const h = await harness();
    const a = await h.seed();
    // A second person on the same workspace, hence the same credential.
    const user = await h.storage.users.create(
      { name: 'Teammate', email: 'mate@example.test', role: 'member' },
      h.clock.now(),
    );
    await h.storage.grants.create(
      {
        workspaceId: a.workspace.id,
        userId: user.id,
        groups: [
          'core',
          'orders',
          'offers',
          'shops',
          'catalog',
          'imports',
          'diagnostics',
          'messages',
          'reports',
        ],
        customerData: false,
        accounting: false,
      },
      h.clock.now(),
    );
    const bToken = newToken('device');
    await h.storage.tokens.create(
      {
        kind: 'device',
        userId: user.id,
        workspaceId: a.workspace.id,
        name: 'laptop',
        hash: await hashToken(bToken),
        expiresAt: h.clock.now() + 86_400_000,
      },
      h.clock.now(),
    );
    const path = `/w/${a.slug}/mcp`;
    let refused = 0;
    for (let i = 0; i < 40; i++) {
      const res = await h.mcp(path, a.token, callTool('list_shops', {}, i + 1));
      const text = await res.text();
      if (text.includes('MB_RATE_LIMITED')) {
        refused++;
        expect(text).toContain('your share of');
      }
    }
    // The default window is 60 a minute and the default share a half: 30 served, the rest refused.
    expect(h.fake.apiRequests.filter((r) => r.path === '/shops')).toHaveLength(30);
    expect(refused).toBe(10);
    const mate = await (await h.mcp(path, bToken, callTool('list_shops', {}, 99))).text();
    expect(mate).not.toContain('MB_RATE_LIMITED');
    expect(h.fake.apiRequests.filter((r) => r.path === '/shops')).toHaveLength(31);
  });
});

describe('the request time limit reaches the upstream call', () => {
  it('aborts the fetch when the request time limit fires, long before the per-request upstream timeout', async () => {
    let abortedAt: number | undefined;
    const started = Date.now();
    const h = await harness({
      config: { requestTimeoutMs: 100 },
      limits: { requestTimeoutMs: 30_000 },
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            abortedAt = Date.now() - started;
            reject(new Error('aborted'));
          });
        }),
    });
    const s = await h.seed();
    const res = await h.mcp(`/w/${s.slug}/mcp`, s.token, callTool('whoami'));
    expect(res.status).toBe(504);
    await new Promise((r) => setTimeout(r, 100));
    expect(abortedAt).toBeDefined();
    expect(abortedAt ?? 0).toBeLessThan(2_000);
  });
});

describe('anonymous refusals and client addresses', () => {
  it('writes one token.refused row per address and minute, then again after the window', async () => {
    const h = await harness({ clientAddress: () => '203.0.113.7' });
    const s = await h.seed();
    const call = () => h.mcp(`/w/${s.slug}/mcp`, newToken('device'), rpc('ping'));
    for (let i = 0; i < 4; i++) expect((await call()).status).toBe(401);
    expect((await h.storage.audit.list()).items).toHaveLength(1);
    h.clock.advance(61_000);
    await call();
    expect((await h.storage.audit.list()).items).toHaveLength(2);
  });

  it('buckets IPv6 clients by /64: the lock-out follows the prefix, not the host part', async () => {
    let n = 0;
    const h = await harness({ clientAddress: () => `2001:db8:1:2:${(++n).toString(16)}::1` });
    const s = await h.seed();
    for (let i = 0; i < 6; i++) await h.mcp(`/w/${s.slug}/mcp`, newToken('device'), rpc('ping'));
    const blocked = await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'));
    expect(blocked.status).toBe(429);
  });

  it.each([
    '127.0.0.1',
    '::1',
    '10.0.0.5',
    '172.17.0.1',
    '192.168.1.9',
    '::ffff:127.0.0.1',
    'fe80::1',
    'garbage',
  ])('never blocks, only throttles audit rows, for %s (not a real client)', async (address) => {
    const h = await harness({ clientAddress: () => address });
    const s = await h.seed();
    for (let i = 0; i < 20; i++)
      expect((await h.mcp(`/w/${s.slug}/mcp`, newToken('device'), rpc('ping'))).status).toBe(401);
    expect((await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'))).status).toBe(200);
    expect((await h.storage.audit.list()).items.filter((r) => r.kind === 'auth')).toHaveLength(1);
  });

  it('clientBucket', () => {
    expect(clientBucket('203.0.113.7')).toBe('203.0.113.7');
    expect(clientBucket('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(clientBucket('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(clientBucket('2001:DB8:1:2::9')).toBe('2001:db8:1:2::/64');
    expect(clientBucket('[2001:db8:1:2::9]')).toBe('2001:db8:1:2::/64');
    expect(clientBucket(undefined)).toBeUndefined();
    expect(clientBucket('::')).toBeUndefined();
    expect(clientBucket('fd00::1')).toBeUndefined();
    expect(clientBucket('100.64.0.1')).toBeUndefined();
  });
});
