// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/index.ts';
import { harness, PUBLIC_URL, rpc } from './helpers.ts';

describe('Host and Origin (DNS rebinding)', () => {
  it('refuses another Host and another Origin with generic bodies', async () => {
    const h = await harness();
    const s = await h.seed();
    const wrongHost = await h.request(`https://evil.test/w/${s.slug}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(rpc('ping')),
    });
    expect(wrongHost.status).toBe(421);
    const body = await wrongHost.text();
    expect(body).not.toContain('evil.test');
    expect(JSON.parse(body).error.code).toBe('MB_HOST_REFUSED');

    const wrongOrigin = await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'), {
      origin: 'https://evil.test',
    });
    expect(wrongOrigin.status).toBe(403);
    expect(await wrongOrigin.text()).not.toContain('evil.test');

    const rightOrigin = await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'), { origin: PUBLIC_URL });
    expect(rightOrigin.status).toBe(200);
  });

  it('accepts the public host with its default port spelled out, nothing else', async () => {
    const h = await harness();
    const s = await h.seed();
    const ok = await h.request(`https://mcp.example.test:443/w/${s.slug}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${s.token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(rpc('ping')),
    });
    expect(ok.status).toBe(200);
    const other = await h.request('https://mcp.example.test:8443/anything');
    expect(other.status).toBe(421);
  });

  it('exempts only /healthz from the Host check', async () => {
    const h = await harness();
    expect((await h.request('https://127.0.0.1:9/healthz')).status).toBe(200);
    expect((await h.request('https://127.0.0.1:9/nothing')).status).toBe(421);
  });
});

describe('headers', () => {
  it('sends HSTS only for an https public URL', async () => {
    const secure = await harness();
    const res = await secure.request('/healthz');
    expect(res.headers.get('strict-transport-security')).toMatch(/max-age=\d+/);

    const plain = await harness({ config: { publicUrl: 'http://mcp.example.test' } });
    const res2 = await plain.request('http://mcp.example.test/healthz');
    expect(res2.headers.get('strict-transport-security')).toBeNull();
    expect(res2.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('carries the standard headers on every response and none that name the server', async () => {
    const h = await harness();
    const s = await h.seed();
    const responses = [
      await h.request('/healthz'),
      await h.request('/nope'),
      await h.request(`/w/${s.slug}/mcp`, { method: 'POST' }),
      await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping')),
    ];
    for (const r of responses) {
      expect(r.headers.get('x-content-type-options')).toBe('nosniff');
      expect(r.headers.get('referrer-policy')).toBe('no-referrer');
      expect(r.headers.get('cache-control')).toBe('no-store');
      expect(r.headers.get('server')).toBeNull();
      expect(r.headers.get('x-powered-by')).toBeNull();
    }
    expect(responses[0]?.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(responses[1]?.headers.get('content-security-policy')).toContain("default-src 'none'");
    // The MCP route too, its answer and its refusal (ASVS 3.4.6).
    for (const r of responses) {
      expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(r.headers.get('x-frame-options')).toBe('DENY');
    }
  });
});

describe('routes', () => {
  it('/healthz answers exactly "ok"', async () => {
    const h = await harness();
    const res = await h.request('/healthz');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await res.text()).toBe('ok');
  });

  it.each(['/w', '/w/harbor-lane', '/w/harbor-lane/mcp/extra', '/admin/api', '/healthz/x', '/mcp', '/.env'])(
    'answers 404 without detail for %s',
    async (path) => {
      const h = await harness();
      const res = await h.request(path);
      expect(res.status).toBe(404);
      expect(JSON.parse(await res.text())).toEqual({
        error: { code: 'MB_NOT_FOUND', message: 'Not found.' },
      });
    },
  );

  it('mounts the admin API under /admin/api/v1', async () => {
    const h = await harness();
    // The admin API answers there (unauthenticated: 401), and nowhere else.
    expect((await h.request('/admin/api/v1/users')).status).toBe(401);
    expect((await h.request('/admin/v1/users')).status).toBe(404);
    expect((await h.request('/api/v1/users')).status).toBe(404);
    // /admin/users is the panel's page: a sign-in redirect, not the API
    expect((await h.request('/admin/users')).status).toBe(303);
  });
});

describe('caps and time limit', () => {
  it('refuses a request body over the cap with 413, by Content-Length and while reading', async () => {
    const h = await harness({ config: { maxRequestBytes: 1024 } });
    const s = await h.seed();
    const big = JSON.stringify({ ...rpc('ping'), padding: 'x'.repeat(4096) });
    const res = await h.request(`/w/${s.slug}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' },
      body: big,
    });
    expect(res.status).toBe(413);
    expect(JSON.parse(await res.text()).error.code).toBe('MB_PAYLOAD_TOO_LARGE');
    const declared = await h.request(`/w/${s.slug}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${s.token}`,
        'content-type': 'application/json',
        'content-length': '999999',
      },
      body: '{}',
    });
    expect(declared.status).toBe(413);
  });

  it('refuses a response over the cap with 502 and no part of it', async () => {
    const h = await harness({ limits: { maxResponseBytes: 300 } });
    const s = await h.seed();
    const res = await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('tools/list'));
    expect(res.status).toBe(502);
    expect(JSON.parse(await res.text()).error.code).toBe('MB_RESPONSE_TOO_LARGE');
  });

  it('answers 504 when a request takes longer than the time limit, and aborts the call', async () => {
    let aborted = false;
    const h = await harness({
      config: { requestTimeoutMs: 100 },
      limits: { requestTimeoutMs: 400 },
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        }),
    });
    const s = await h.seed();
    const res = await h.mcp(
      `/w/${s.slug}/mcp`,
      s.token,
      rpc('tools/call', { name: 'whoami', arguments: {} }),
    );
    expect(res.status).toBe(504);
    expect(JSON.parse(await res.text()).error.code).toBe('MB_REQUEST_TIMEOUT');
    await new Promise((r) => setTimeout(r, 600));
    expect(aborted).toBe(true);
  });
});

describe('configuration', () => {
  it('refuses an endpoint override outside test mode and a malformed public URL', async () => {
    const h = await harness();
    expect(() => createApp({ ...h.deps, endpointOverride: 'http://127.0.0.1:9' })).toThrow();
    expect(() => createApp({ ...h.deps, config: { ...h.deps.config, publicUrl: 'ftp://x' } })).toThrow();
    expect(() => createApp({ ...h.deps, config: { ...h.deps.config, publicUrl: 'nonsense' } })).toThrow();
    expect(() =>
      createApp({
        ...h.deps,
        config: { ...h.deps.config, testMode: true },
        endpointOverride: 'http://127.0.0.1:9',
      }),
    ).not.toThrow();
  });
});
