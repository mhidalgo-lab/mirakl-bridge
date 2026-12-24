// SPDX-License-Identifier: Apache-2.0
// `serve`: every fail-closed boot path (messages never hold key material) and a running server.
import { chmodSync, statSync } from 'node:fs';
import { generateMasterKey } from '@mirakl-bridge/auth';
import { createLogger } from '@mirakl-bridge/core';
import { openSqliteStorage } from '@mirakl-bridge/storage-sqlite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { ConfigError } from '../src/config.ts';
import { type ServeHandle, startServe } from '../src/serve/index.ts';
import { cli, freePort, type Scratch, scratch, seed } from './cli-helpers.ts';
import { type FakeHttpServer, serveFake } from './fake-server.ts';

let upstream: FakeHttpServer;
beforeAll(async () => {
  upstream = await serveFake(new FakeMirakl());
});
afterAll(() => upstream.close());

const scratches: Scratch[] = [];
const handles: ServeHandle[] = [];
afterAll(async () => {
  for (const h of handles) await h.close().catch(() => undefined);
  for (const s of scratches) s.cleanup();
});

function make(extra: Record<string, string> = {}): Scratch {
  const s = scratch(upstream.endpoint, extra);
  scratches.push(s);
  return s;
}

async function serveEnv(s: Scratch, extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const port = await freePort();
  return { ...s.env, MB_PUBLIC_URL: `http://127.0.0.1:${port}`, MB_LISTEN: `127.0.0.1:${port}`, ...extra };
}

const lines: string[] = [];
const logger = createLogger({ level: 'debug', sink: (l) => lines.push(l) });

async function bootError(
  env: Record<string, string>,
  resolve?: (h: string) => Promise<string[]>,
): Promise<string> {
  try {
    handles.push(await startServe(env, { logger, ...(resolve === undefined ? {} : { resolve }) }));
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    return (e as Error).message;
  }
  throw new Error('expected the server to refuse to start');
}

describe('serve: fails closed', () => {
  it('without a master key, or with a malformed one, naming the setting and never the value', async () => {
    const s = make();
    const { MB_MASTER_KEY: _drop, ...noKey } = await serveEnv(s);
    expect(await bootError(noKey)).toMatch(/MB_MASTER_KEY is not set\. Set MB_MASTER_KEY to v<N>/);
    const bad = 'v1:not-a-real-key-but-secret-looking-text-0123456789';
    const message = await bootError({ ...noKey, MB_MASTER_KEY: bad });
    expect(message).toMatch(/MB_MASTER_KEY is malformed/);
    expect(message).not.toContain('secret-looking');
    const prev = await bootError({
      ...(await serveEnv(s)),
      MB_MASTER_KEY_PREVIOUS: 'garbage-previous-value',
    });
    expect(prev).toMatch(/MB_MASTER_KEY_PREVIOUS has a malformed entry/);
    expect(prev).not.toContain('garbage-previous-value');
  });

  it('on a wrong master key, found at boot from the stored secrets', async () => {
    const s = make();
    await seed(s.env);
    const wrong = generateMasterKey(1);
    const message = await bootError(await serveEnv(s, { MB_MASTER_KEY: wrong }));
    expect(message).toMatch(/credential "operator" cannot be opened/);
    expect(message).not.toContain(wrong.slice(3));
    expect(message).not.toContain(s.masterKey.slice(3));
    // A key of another version says which one is missing.
    const v2 = await bootError(await serveEnv(s, { MB_MASTER_KEY: generateMasterKey(2) }));
    expect(v2).toMatch(/version 1/);
    expect(v2).toMatch(/MB_MASTER_KEY_PREVIOUS/);
  });

  it('on an unreadable database', async () => {
    const s = make();
    const message = await bootError(await serveEnv(s, { MB_DATABASE: `${s.dir}/missing-dir/bridge.db` }));
    expect(message).toMatch(/MB_DATABASE cannot be opened/);
    const notSqlite = `${s.dir}/not-a-database.db`;
    (await import('node:fs')).writeFileSync(
      notSqlite,
      'this is not a sqlite file at all, just text'.repeat(20),
    );
    expect(await bootError(await serveEnv(s, { MB_DATABASE: notSqlite }))).toMatch(
      /MB_DATABASE cannot be opened|could not be opened or migrated/,
    );
  });

  it('on a stored instance that breaks the URL policy, listing every problem', async () => {
    const s = make({ MB_ALLOWED_INSTANCE_DOMAINS: 'shop.example.com' });
    await seed(s.env);
    const add = await cli(
      ['admin', 'instance', 'add', '--name', 'custom', '--url', 'https://mkt.shop.example.com'],
      s.env,
    );
    expect(add.err).toBe('');
    expect(add.code).toBe(0);
    // The allowed domain is gone: that instance is refused at boot. (DNS is stubbed.)
    const env = await serveEnv(s, { MB_ALLOWED_INSTANCE_DOMAINS: '' });
    delete (env as Record<string, string | undefined>)['MB_ALLOWED_INSTANCE_DOMAINS'];
    const message = await bootError(env, async () => ['93.184.216.34']);
    expect(message).toMatch(/Refusing to start: 1 stored instance\(s\)/);
    expect(message).toMatch(
      /instance "custom": the instance host .* is not under mirakl\.net or an allowed domain/,
    );
    // Allowed again, but the name now resolves to a private address.
    const strict = { ...(await serveEnv(s)), MB_TEST_MODE: 'false' } as Record<string, string | undefined>;
    delete strict['MB_TEST_ENDPOINT'];
    const priv = await bootError(strict as Record<string, string>, async () => ['10.0.0.7']);
    expect(priv).toMatch(/Refusing to start: 2 stored instance\(s\)/);
    expect(priv).toMatch(/instance "custom": the instance host resolves to a private address/);
    expect(priv).toMatch(/instance "harbor": the instance host resolves to a private address/);
    // A resolver failure is a clear problem per instance, not a stack trace; DNS down blocks boot (fail closed).
    const down = await bootError(strict as Record<string, string>, async () => {
      throw new Error('getaddrinfo ENOTFOUND harbor-lane.mirakl.net');
    });
    expect(down).toMatch(/Refusing to start: 2 stored instance\(s\)/);
    expect(down).toMatch(/instance "harbor": the host could not be resolved/);
    expect(down).not.toMatch(/getaddrinfo|ENOTFOUND/);
    // ... unless private addresses are allowed on purpose.
    const ok = await startServe(
      { ...(strict as Record<string, string>), MB_ALLOW_PRIVATE_ADDRESSES: 'true' },
      { logger },
    );
    await ok.close();
  });

  it('refuses a missing public URL and an address in use', async () => {
    const s = make();
    const { MB_PUBLIC_URL: _p, ...noUrl } = await serveEnv(s);
    expect(await bootError(noUrl)).toMatch(/MB_PUBLIC_URL is not set/);
    const first = await startServe(await serveEnv(s), { logger });
    const clash = await bootError({
      ...(await serveEnv(s)),
      MB_LISTEN: `127.0.0.1:${first.port}`,
      MB_PUBLIC_URL: first.publicUrl,
    });
    expect(clash).toMatch(/Cannot listen on 127\.0\.0\.1:\d+ \(EADDRINUSE\)/);
    await first.close();
  });
});

describe('serve: running', () => {
  it('answers /healthz, refuses unknown hosts and paths, logs one startup line and stops cleanly', async () => {
    const s = make();
    const { adminToken } = await seed(s.env);
    lines.length = 0;
    const env = await serveEnv(s);
    const h = await startServe(env, { logger });
    try {
      const startup = lines.map((l) => JSON.parse(l)).find((l) => l.msg === 'serving');
      expect(startup).toMatchObject({ publicUrl: env['MB_PUBLIC_URL'], workspaces: 1 });
      expect(startup.listen).toBe(`127.0.0.1:${h.port}`);
      const base = `http://127.0.0.1:${h.port}`;
      const ok = await fetch(`${base}/healthz`);
      expect([ok.status, await ok.text()]).toEqual([200, 'ok']);
      expect((await fetch(`${base}/nothing`)).status).toBe(404);
      // The admin API answers with an admin token, over the real socket.
      const me = await fetch(`${base}/admin/api/v1/me`, {
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(me.status).toBe(200);
      expect((await me.json()).user.email).toBe('ada@harbor-lane.example');
      // A forged Host header is refused (DNS rebinding defence).
      const forged = await new Promise<number>((resolve, reject) => {
        import('node:http').then(({ request }) => {
          const r = request(
            {
              host: '127.0.0.1',
              port: h.port,
              path: '/w/harbor/mcp',
              method: 'POST',
              headers: { host: 'evil.example.com' },
            },
            (res) => {
              res.resume();
              resolve(res.statusCode ?? 0);
            },
          );
          r.on('error', reject);
          r.end('{}');
        });
      });
      expect(forged).toBe(421);
    } finally {
      await h.close();
    }
    await expect(fetch(`http://127.0.0.1:${h.port}/healthz`)).rejects.toThrow();
    // No key material and no token in any log line.
    const all = lines.join('\n');
    expect(all).not.toContain(s.masterKey.slice(3));
    expect(all).not.toContain(adminToken);
  });

  it('warns at boot when no enabled provider satisfies a sign-in setting (ADR-0039)', async () => {
    const s = make({
      MB_GITHUB_CLIENT_ID: 'id',
      MB_GITHUB_CLIENT_SECRET: 'not-a-real-secret',
      MB_REAUTH_REQUIRE_PROOF: 'true',
    });
    lines.length = 0;
    const h = await startServe(await serveEnv(s), { logger });
    handles.push(h);
    expect(lines.join('\n')).toContain('no enabled provider can prove a recent sign-in');
  });

  it('warns loudly when the public URL is http and not loopback, and when test mode is on', async () => {
    const s = make();
    lines.length = 0;
    const h = await startServe(await serveEnv(s, { MB_PUBLIC_URL: 'http://bridge.example.com' }), { logger });
    await h.close();
    const warns = lines
      .map((l) => JSON.parse(l))
      .filter((l) => l.level === 'warn')
      .map((l) => l.msg as string);
    expect(warns.some((m) => /MB_PUBLIC_URL is http, not https/.test(m))).toBe(true);
    expect(warns.some((m) => /MB_TEST_MODE is on/.test(m))).toBe(true);
    lines.length = 0;
    const quiet = await startServe(await serveEnv(s), { logger });
    await quiet.close();
    expect(lines.some((l) => /MB_PUBLIC_URL is http/.test(l))).toBe(false);
  });

  it('purges old audit rows at start', async () => {
    const s = make();
    await seed(s.env);
    const storage = openSqliteStorage(s.env['MB_DATABASE'] as string);
    await storage.migrate();
    await storage.audit.append({ at: 1_000, kind: 'tool', action: 'whoami', outcome: 'ok' });
    const fresh = await storage.audit.list({ limit: 100 });
    expect(fresh.items.some((r) => r.at === 1_000)).toBe(true);
    await storage.close();
    const h = await startServe(await serveEnv(s, { MB_AUDIT_RETENTION_DAYS: '30' }), { logger });
    await h.close();
    const after = openSqliteStorage(s.env['MB_DATABASE'] as string);
    expect((await after.audit.list({ limit: 100 })).items.some((r) => r.at === 1_000)).toBe(false);
    expect((await after.audit.list({ limit: 100 })).items.length).toBeGreaterThan(0);
    await after.close();
  });
});

describe('serve: plain http as a trusted proxy reports it (ADR-0038)', () => {
  const send = async (port: number, path: string, headers: Record<string, string>) => {
    const { request } = await import('node:http');
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const r = request({ host: '127.0.0.1', port, path, method: 'POST', headers }, (res) => {
        let body = '';
        res.on('data', (part) => {
          body += part;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      });
      r.on('error', reject);
      r.end('{}');
    });
  };

  it('is refused from a trusted proxy only, and an absent header changes nothing', async () => {
    const s = make();
    await seed(s.env);
    const host = 'bridge.example.com';
    for (const [proxies, expected] of [
      ['127.0.0.1', 421],
      ['10.0.0.0/8', 401],
      [undefined, 401],
    ] as const) {
      const h = await startServe(
        await serveEnv(s, {
          MB_PUBLIC_URL: `https://${host}`,
          ...(proxies === undefined ? {} : { MB_TRUSTED_PROXIES: proxies }),
        }),
        { logger },
      );
      try {
        const marked = await send(h.port, '/w/harbor/mcp', { host, 'x-forwarded-proto': 'http' });
        expect(marked.status, String(proxies)).toBe(expected);
        expect((await send(h.port, '/w/harbor/mcp', { host })).status).toBe(401);
        expect((await send(h.port, '/w/harbor/mcp', { host, 'x-forwarded-proto': 'https' })).status).toBe(
          401,
        );
      } finally {
        await h.close();
      }
    }
  });

  it('copies audit rows to standard error with MB_AUDIT_LOG, whatever the log level', async () => {
    const s = make({ MB_AUDIT_LOG: 'true' });
    const said: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((line) => void said.push(String(line)));
    try {
      await seed(s.env);
    } finally {
      spy.mockRestore();
    }
    const actions = said.filter((l) => l.includes('"msg":"audit"')).map((l) => JSON.parse(l).action);
    expect(actions).toContain('owner.bootstrap');
    expect(actions).toContain('token.create');
  });
});

describe.skipIf(process.platform === 'win32')('serve: database file modes (P9-14, finding F4)', () => {
  it('warns about a database others can read, leaves the mode alone and starts', async () => {
    const s = make();
    await seed(s.env);
    const path = s.env['MB_DATABASE'] as string;
    const warned = () => lines.filter((l) => l.includes('open to other users'));
    lines.length = 0;
    handles.push(await startServe(await serveEnv(s), { logger }));
    expect(warned()).toEqual([]);
    chmodSync(path, 0o644);
    handles.push(await startServe(await serveEnv(s), { logger }));
    expect(warned()).toHaveLength(1);
    expect(warned()[0]).toContain('(0644)');
    expect(statSync(path).mode & 0o777).toBe(0o644);
  });
});
