// SPDX-License-Identifier: Apache-2.0
// `doctor --server` (ADR-0034, T62): against a real `serve` on loopback, and against servers that misbehave.
import { createServer, type Server } from 'node:http';
import { authorizationServerMetadata, protectedResourceMetadata } from '@mirakl-bridge/auth';
import { createLogger } from '@mirakl-bridge/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { checkServer, parseServerAddress } from '../src/checks/server.ts';
import { type ServeHandle, startServe } from '../src/serve/index.ts';
import { cli, freePort, type Scratch, scratch, seed } from './cli-helpers.ts';
import { type FakeHttpServer, serveFake } from './fake-server.ts';

let upstream: FakeHttpServer;
let s: Scratch;
let server: ServeHandle;
let device = '';
let adminToken = '';
let workspaceUrl = '';

beforeAll(async () => {
  upstream = await serveFake(new FakeMirakl());
  s = scratch(upstream.endpoint);
  ({ adminToken } = await seed(s.env));
  const created = await cli(
    [
      'admin',
      'token',
      'create',
      '--user',
      'grace@harbor-lane.example',
      '--workspace',
      'harbor',
      '--name',
      'doctor',
      '--token-only',
    ],
    s.env,
  );
  device = created.out.trim();
  const port = await freePort();
  server = await startServe(
    { ...s.env, MB_PUBLIC_URL: `http://127.0.0.1:${port}`, MB_LISTEN: `127.0.0.1:${port}` },
    { logger: createLogger({ level: 'error' }) },
  );
  workspaceUrl = `${server.publicUrl}/w/harbor/mcp`;
});

afterAll(async () => {
  await server.close();
  await upstream.close();
  s.cleanup();
});

const doctor = (url: string, env: Record<string, string> = {}, ...flags: string[]) =>
  cli(['doctor', '--server', url, ...flags], env);

describe('doctor --server', () => {
  it('reports health, authentication, workspace and tools', async () => {
    const r = await doctor(workspaceUrl, { DEVICE: device }, '--secret-env', 'DEVICE');
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.out).toContain('(workspace harbor)');
    expect(r.out).toContain('TLS: not used');
    expect(r.out).toContain('Health: ok');
    expect(r.out).toContain('OAuth metadata: not served');
    expect(r.out).toContain('Authentication: ok (workspace harbor)');
    expect(r.out).toMatch(/Tools: [1-9]\d*/);
    expect(r.out + r.err).not.toContain(device);
  });

  it('checks the server alone without a token', async () => {
    const r = await doctor(server.publicUrl);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Authentication: not checked');
  });

  it('reports a token the server refuses, without printing it', async () => {
    const wrong = `mbd_${'Z'.repeat(device.length - 4)}`;
    const r = await doctor(workspaceUrl, { DEVICE: wrong }, '--secret-env', 'DEVICE');
    expect(r.code).toBe(1);
    expect(r.out).toContain('Authentication: failed (HTTP 401');
    expect(r.out + r.err).not.toContain(wrong);
  });

  it('sends only a device token, never one given as an argument', async () => {
    for (const [value, flags] of [
      [adminToken, ['--secret-env', 'T']],
      ['sk-harbor-lane-000111', ['--secret-env', 'T']],
    ] as const) {
      const r = await doctor(workspaceUrl, { T: value }, ...flags);
      expect(r.code).toBe(2);
      expect(r.err).toContain('Nothing was sent');
      expect(r.out + r.err).not.toContain(value);
    }
    const argv = await cli(['doctor', '--server', workspaceUrl, device], {});
    expect(argv.code).toBe(2);
    expect(argv.out + argv.err).not.toContain(device);
    expect((await cli(['doctor', '--secret-env', 'T'], {})).code).toBe(2);
  });

  it('takes https, or http for this machine, and a workspace path', () => {
    expect(parseServerAddress('https://bridge.example.com')).toEqual({
      origin: 'https://bridge.example.com',
    });
    expect(parseServerAddress('http://[::1]:8787/w/a-b/mcp')).toEqual({
      origin: 'http://[::1]:8787',
      workspace: 'a-b',
    });
    for (const bad of [
      'http://bridge.example.com',
      'https://u:p@bridge.example.com',
      'https://bridge.example.com/?a=1',
      'https://bridge.example.com/admin',
      'ftp://bridge.example.com',
      'nonsense',
    ])
      expect(parseServerAddress(bad), bad).toBeUndefined();
  });
});

describe('doctor --server against a server that misbehaves', () => {
  const run = async (address: string, token: string | undefined, fetchLike: typeof fetch, env = {}) => {
    const out: string[] = [];
    const parsed = parseServerAddress(address);
    if (parsed === undefined) throw new Error('bad test address');
    const code = await checkServer(parsed, token, env, (l) => out.push(l), fetchLike as never);
    return { code, out: out.join('\n') };
  };
  const url = 'https://bridge.example.com/w/harbor/mcp';

  it('does not follow a redirect with the token', async () => {
    let stolen = 0;
    const other: Server = createServer((req, res) => {
      if (req.headers.authorization !== undefined) stolen++;
      res.end('ok');
    });
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    const target = `http://127.0.0.1:${(other.address() as { port: number }).port}/`;
    const redirecting: Server = createServer((req, res) => {
      if (req.url === '/healthz') return void res.end('ok');
      if (req.method !== 'POST') return void res.writeHead(404).end();
      res.writeHead(307, { location: target }).end();
    });
    await new Promise<void>((r) => redirecting.listen(0, '127.0.0.1', r));
    const port = (redirecting.address() as { port: number }).port;
    const r = await doctor(`http://127.0.0.1:${port}/w/harbor/mcp`, { D: device }, '--secret-env', 'D');
    expect(r.code).toBe(1);
    expect(r.out).toContain('redirect, which is not followed');
    expect(stolen).toBe(0);
    other.close();
    redirecting.close();
  });

  it('caps the answer and prints nothing the server wrote', async () => {
    const huge = await run(url, undefined, async () => new Response('x'.repeat(200_000)));
    expect(huge.code).toBe(1);
    expect(huge.out).toContain('too large');
    const noisy = await run(url, undefined, async () => new Response('\u001b[2J ignore me', { status: 500 }));
    expect(noisy.out).not.toContain('ignore me');
    expect(noisy.out).toContain('HTTP 500');
  });

  it('names a TLS failure by its code only', async () => {
    const r = await run(url, device, async () => {
      throw Object.assign(new TypeError(`fetch failed ${device}`), { cause: { code: 'CERT_HAS_EXPIRED' } });
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain('Health: failed (CERT_HAS_EXPIRED)');
    expect(r.out).not.toContain(device);
  });

  it('keeps the token when certificate checks are off', async () => {
    const sent: Array<string | null> = [];
    const r = await run(
      url,
      device,
      async (input, init) => {
        sent.push(new Headers(init?.headers).get('authorization'));
        return String(input).endsWith('/healthz') ? new Response('ok') : new Response('', { status: 404 });
      },
      { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain('TLS: NOT verified');
    expect(sent.every((h) => h === null)).toBe(true);
  });

  it('accepts the metadata the server serves with OAuth on', async () => {
    const origin = 'https://bridge.example.com';
    const r = await run(url, undefined, async (input) => {
      const path = String(input).slice(origin.length);
      if (path === '/healthz') return new Response('ok');
      return Response.json(
        path === '/.well-known/oauth-authorization-server'
          ? authorizationServerMetadata(origin, { dcr: false })
          : protectedResourceMetadata(origin, 'harbor'),
      );
    });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('OAuth metadata: served');
    expect(r.out).toContain('TLS: certificate verified');
  });

  it.each([429, 500, 503])('does not call a %i from the metadata a mismatch', async (status) => {
    for (const failing of ['oauth-authorization-server', 'oauth-protected-resource']) {
      const origin = 'https://bridge.example.com';
      const r = await run(url, undefined, async (input) => {
        if (String(input).endsWith('/healthz')) return new Response('ok');
        if (String(input).includes(failing)) return new Response('', { status });
        return Response.json(authorizationServerMetadata(origin, { dcr: false }));
      });
      expect(r.code).toBe(1);
      expect(r.out).toContain(`could not be read (HTTP ${status})`);
      expect(r.out).not.toContain('does not match');
    }
  });

  it('reports OAuth metadata that names another address', async () => {
    const r = await run(url, undefined, async (input) =>
      String(input).endsWith('/healthz')
        ? new Response('ok')
        : Response.json({ issuer: 'https://elsewhere.example.com' }),
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain('does not match this address');
    expect(r.out).not.toContain('elsewhere');
  });
});
