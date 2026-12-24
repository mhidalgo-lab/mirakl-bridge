// SPDX-License-Identifier: Apache-2.0
// The Worker end to end under workerd (P3-01, P3-06): requests go through the Worker's own `fetch` export, each in its
// own request context, against the test D1 database. Mirakl is the fake instance of the core harness.
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { bootRuntime } from '../src/boot.ts';
import { SCHEDULE_CRON } from '../src/crons.ts';
import type { WorkerEnv } from '../src/env.ts';
import worker from '../src/index.ts';
import { mcpRequest, PUBLIC_URL, rpcResult, type SeededWorld, seedWorld } from './world.ts';

const self = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;

let world: SeededWorld;
const fake = new FakeMirakl();

beforeAll(async () => {
  world = await seedWorld();
});

afterEach(() => vi.restoreAllMocks());

function mockMirakl(): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('https://harbor-lane.mirakl.net/')) return fake.fetch(url, init ?? {});
    return real(input, init);
  });
}

describe('worker fetch', () => {
  it('answers /healthz', async () => {
    const res = await self.fetch(new Request(`${PUBLIC_URL}/healthz`));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
  });

  it('serves the panel: the sign-in page with its headers, and a redirect to sign-in for a visitor', async () => {
    const page = await self.fetch(new Request(`${PUBLIC_URL}/auth/sign-in`));
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('No sign-in method is configured');
    expect(page.headers.get('content-security-policy')).toContain("script-src 'self'");
    const visitor = await self.fetch(new Request(`${PUBLIC_URL}/admin`, { redirect: 'manual' }));
    expect(visitor.status).toBe(303);
    expect(visitor.headers.get('location')).toBe('/auth/sign-in?return=%2Fadmin');
  });

  it('serves many concurrent requests of a cold isolate: no promise crosses a request boundary', async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, () => self.fetch(new Request(`${PUBLIC_URL}/healthz`))),
    );
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
    // Concurrent MCP calls touch D1 (access, limits, audit) from several request contexts at once.
    const calls = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        self.fetch(mcpRequest(world, { method: 'tools/list', params: {} }, i + 1)),
      ),
    );
    for (const res of calls) {
      expect(res.status).toBe(200);
      expect((await rpcResult(res)).result).toBeDefined();
    }
  });

  it('refuses a host other than the public URL (DNS-rebinding defence)', async () => {
    const res = await self.fetch(
      new Request('https://other.example.test/w/harbor-lane/mcp', { method: 'POST' }),
    );
    expect(res.status).toBe(421);
  });

  it('refuses plain http when the public URL is https, before it looks at the token', async () => {
    const res = await self.fetch(
      new Request(`${PUBLIC_URL.replace('https:', 'http:')}/w/harbor-lane/mcp`, {
        method: 'POST',
        headers: { authorization: 'Bearer mbd_nope', 'content-type': 'application/json' },
        body: '{}',
      }),
    );
    expect(res.status).toBe(421);
    expect(await res.json()).toMatchObject({ error: { code: 'MB_HOST_REFUSED' } });
    // The Worker's own answers carry the same headers as the app's (ASVS 3.4).
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('strict-transport-security')).toContain('max-age');
  });

  it('gives one 401 for a bad token, with security headers', async () => {
    const res = await self.fetch(
      new Request(`${PUBLIC_URL}/w/harbor-lane/mcp`, {
        method: 'POST',
        headers: { authorization: 'Bearer mbd_nope', 'content-type': 'application/json' },
        body: '{}',
      }),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('strict-transport-security')).toContain('max-age');
  });

  it('runs a tool call against Mirakl and records it in the D1 audit log', async () => {
    mockMirakl();
    const res = await self.fetch(
      mcpRequest(world, { method: 'tools/call', params: { name: 'search_orders', arguments: { limit: 2 } } }),
    );
    expect(res.status).toBe(200);
    const msg = await rpcResult(res);
    expect((msg.result as { isError?: boolean }).isError).not.toBe(true);
    const audit = await world.storage.audit.list({ workspaceId: world.workspaceId, limit: 10 });
    expect(audit.items.some((a) => a.action === 'search_orders' && a.outcome === 'ok')).toBe(true);
  });
});

describe('worker security events (ADR-0038, ADR-0040)', () => {
  it('ignores X-Forwarded-Proto: the platform’s own URL says how the request came', async () => {
    const request = mcpRequest(world, { method: 'ping', params: {} });
    request.headers.set('x-forwarded-proto', 'http');
    expect((await self.fetch(request)).status).toBe(200);
  });

  it('says one line a minute for plain http, with nothing of the request', async () => {
    // Past the window of the refusal another test made in this isolate.
    const later = Date.now() + 3_600_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    const said: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line) => void said.push(String(line)));
    const call = () =>
      worker.fetch(
        new Request(`${PUBLIC_URL.replace('https:', 'http:')}/w/attacker-text/mcp`, { method: 'POST' }),
        env as unknown as WorkerEnv,
        createExecutionContext(),
      );
    for (let i = 0; i < 5; i++) expect((await call()).status).toBe(421);
    expect(said).toHaveLength(1);
    expect(JSON.parse(said[0] ?? '{}')).toMatchObject({ level: 'warn', event: 'plain-http' });
    expect(said[0]).not.toContain('attacker-text');
    vi.spyOn(Date, 'now').mockReturnValue(later + 60_000);
    await call();
    expect(JSON.parse(said[1] ?? '{}')).toMatchObject({ event: 'plain-http', suppressed: 4 });
  });

  it('copies audit rows to the log with MB_AUDIT_LOG, and only then', async () => {
    mockMirakl();
    const said: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line) => void said.push(String(line)));
    const call = () => mcpRequest(world, { method: 'tools/call', params: { name: 'whoami', arguments: {} } });
    for (const [on, expected] of [
      [undefined, 0],
      ['true', 1],
    ] as const) {
      said.length = 0;
      const runtime = await bootRuntime({
        ...(env as unknown as WorkerEnv),
        MB_LOG_LEVEL: 'error',
        ...(on === undefined ? {} : { MB_AUDIT_LOG: on }),
      });
      expect((await runtime.app.fetch(call(), env, createExecutionContext())).status).toBe(200);
      const copies = said.map((l) => JSON.parse(l)).filter((l) => l.msg === 'audit');
      expect(copies).toHaveLength(expected);
      if (expected === 1) expect(copies[0]).toMatchObject({ action: 'whoami', authId: expect.any(String) });
    }
  });
});

describe('worker scheduled', () => {
  it('purges audit rows past the retention', async () => {
    const old = Date.now() - 200 * 86_400_000;
    await world.storage.audit.append({ at: old, kind: 'auth', action: 'refused', outcome: 'refused' });
    const before = await world.storage.audit.list({ limit: 100 });
    expect(before.items.some((a) => a.at === old)).toBe(true);
    const ctx = createExecutionContext();
    await worker.scheduled(
      createScheduledController({
        cron: SCHEDULE_CRON,
        scheduledTime: new Date('2026-12-15T03:00:00Z').getTime(),
      }),
      env as unknown as WorkerEnv,
    );
    await waitOnExecutionContext(ctx);
    const after = await world.storage.audit.list({ limit: 100 });
    expect(after.items.some((a) => a.at === old)).toBe(false);
  });
});
