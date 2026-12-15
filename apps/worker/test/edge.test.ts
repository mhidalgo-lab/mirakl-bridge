// SPDX-License-Identifier: Apache-2.0
// The optional pre-authentication throttle (P3-04): off without the binding, keyed by the client address, and a refused
// request never reaches D1 or the boot.

import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { edgeThrottle, type RateLimitBinding } from '../src/edge.ts';
import worker from '../src/index.ts';

/** A D1 stand-in that fails the test when anything touches it. */
const untouchableDb = new Proxy(
  {},
  {
    get(_t, prop) {
      throw new Error(`D1 was used (${String(prop)}) by a request the edge refused`);
    },
  },
);

const ctx = { waitUntil: () => undefined };
const req = (ip?: string) =>
  new Request('https://mcp.example.test/w/harbor-lane/mcp', {
    method: 'POST',
    headers: ip === undefined ? {} : { 'cf-connecting-ip': ip },
    body: '{}',
  });

function binding(allow: (key: string) => boolean): RateLimitBinding & { keys: string[] } {
  const keys: string[] = [];
  return {
    keys,
    async limit({ key }) {
      keys.push(key);
      return { success: allow(key) };
    },
  };
}

describe('edge throttle', () => {
  it('does nothing without the binding or without a client address', async () => {
    expect(await edgeThrottle(req('203.0.113.9'), {})).toBeUndefined();
    const b = binding(() => false);
    expect(await edgeThrottle(req(), { EDGE_RATE_LIMIT: b })).toBeUndefined();
    expect(b.keys).toEqual([]);
  });

  it('keys by the client address and answers 429 with Retry-After', async () => {
    const b = binding((key) => key !== '203.0.113.9');
    const refused = await edgeThrottle(req('203.0.113.9'), { EDGE_RATE_LIMIT: b });
    if (refused === undefined) throw new Error('expected a refusal');
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('10');
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('MB_RATE_LIMITED');
    expect(await edgeThrottle(req('198.51.100.4'), { EDGE_RATE_LIMIT: b })).toBeUndefined();
    expect(b.keys).toEqual(['203.0.113.9', '198.51.100.4']);
  });

  it('keys an IPv6 client by its /64 and never throttles a shared (private or loopback) address', async () => {
    const b = binding(() => true);
    await edgeThrottle(req('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), { EDGE_RATE_LIMIT: b });
    await edgeThrottle(req('2001:db8:1:2::1'), { EDGE_RATE_LIMIT: b });
    await edgeThrottle(req('2001:db8:1:3::1'), { EDGE_RATE_LIMIT: b });
    expect(b.keys).toEqual(['2001:db8:1:2::/64', '2001:db8:1:2::/64', '2001:db8:1:3::/64']);
    await edgeThrottle(req('10.0.0.1'), { EDGE_RATE_LIMIT: b });
    await edgeThrottle(req('::1'), { EDGE_RATE_LIMIT: b });
    expect(b.keys).toHaveLength(3);
  });

  it('continues when the binding fails', async () => {
    const lines: string[] = [];
    const broken: RateLimitBinding = {
      limit: async () => {
        throw new Error('platform error with a detail');
      },
    };
    expect(
      await edgeThrottle(req('203.0.113.9'), { EDGE_RATE_LIMIT: broken }, (m) => lines.push(m)),
    ).toBeUndefined();
    expect(lines.join('')).not.toContain('detail');
  });

  it('refuses at the edge before the Worker boots or touches D1', async () => {
    const b = binding(() => false);
    const res = await worker.fetch(
      req('203.0.113.9'),
      { DB: untouchableDb, MB_MASTER_KEY: 'x', EDGE_RATE_LIMIT: b } as never,
      ctx,
    );
    expect(res.status).toBe(429);
    expect(b.keys).toEqual(['203.0.113.9']);
  });

  it('lets a request through to the app when the address is within the limit', async () => {
    const b = binding(() => true);
    const e = env as unknown as Record<string, unknown>;
    const res = await worker.fetch(
      new Request('https://mcp.example.test/healthz', { headers: { 'cf-connecting-ip': '203.0.113.9' } }),
      {
        DB: e['DB'],
        MB_MASTER_KEY: e['MB_MASTER_KEY'],
        MB_PUBLIC_URL: 'https://mcp.example.test',
        EDGE_RATE_LIMIT: b,
      } as never,
      ctx,
    );
    expect(res.status).toBe(200);
    expect(b.keys).toEqual(['203.0.113.9']);
  });
});
