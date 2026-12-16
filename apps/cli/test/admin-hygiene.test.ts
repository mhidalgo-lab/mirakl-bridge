// SPDX-License-Identifier: Apache-2.0
// Secret hygiene of the admin CLI (nothing typed is echoed, secret flags are refused wherever they stand, Ctrl-C at the
// prompt cleans up, plain http only for loopback) and `admin user erase` against a stub of the admin API.
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSecret } from '../src/admin/secret.ts';
import { isStrictLoopbackHost } from '../src/serve/env.ts';
import { cli } from './cli-helpers.ts';

const ENV = { PATH: '' };
const ID = 'usr_abcdefghijklmnopqrstuvwxyz'.slice(0, 30); // usr_ + 26 base32 chars

describe('admin: nothing typed is echoed, secret flags are refused anywhere', () => {
  it('refuses a secret flag before the resource and verb, in both spellings', async () => {
    for (const args of [
      ['admin', '--secret=hunter2hunter2', 'user', 'list'],
      ['--token=mbd_secretsecret', 'admin', 'user', 'list'],
      ['admin', 'init', '--password=hunter2hunter2', '--name', 'a', '--email', 'a@example.com'],
      ['admin', 'key', 'generate', '--key=hunter2hunter2'],
      ['admin', 'nonsense', 'verb', '--api-key=hunter2hunter2'],
    ]) {
      const r = await cli(args, ENV);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.err + r.out).not.toContain('hunter2');
      expect(r.err + r.out).not.toContain('mbd_secretsecret');
    }
    const lead = await cli(['admin', '--secret=hunter2hunter2', 'user', 'list'], ENV);
    expect(lead.err).toMatch(/never read from the command line/);
  });

  it('does not echo user-typed positionals or unknown names in usage errors', async () => {
    const typed = 'sk-live-0123456789abcdef';
    for (const args of [
      ['admin', typed, 'list'],
      ['admin', 'user', typed],
      ['admin', 'user', 'list', typed],
      ['admin', 'token', 'revoke', typed],
      ['admin', 'user', 'show', typed, '--local'],
      [typed],
    ]) {
      const r = await cli(args, { ...ENV, MB_DATABASE: '/nonexistent/x.db', MB_MASTER_KEY: 'v1:x' });
      expect(r.err + r.out, args.join(' ')).not.toContain(typed);
    }
    const unknown = await cli(['admin', 'widget', 'list'], ENV);
    expect(unknown.err).toMatch(/Unknown resource\. Resources: .*user/);
    const verb = await cli(['admin', 'user', 'frobnicate'], ENV);
    expect(verb.err).toMatch(/Unknown verb for "user"\. Verbs: .*list/);
  });
});

describe('admin: plain http only for the loopback hosts', () => {
  it('accepts exactly localhost, 127.0.0.0/8 and ::1', () => {
    for (const h of ['localhost', '127.0.0.1', '127.8.9.10', '::1', '[::1]'])
      expect(isStrictLoopbackHost(h), h).toBe(true);
    for (const h of [
      'app.localhost',
      'evil.localhost',
      'localhost.example.com',
      '127.0.0.1.example.com',
      '10.0.0.1',
      '::2',
    ])
      expect(isStrictLoopbackHost(h), h).toBe(false);
  });
  it('refuses http://x.localhost for the remote target', async () => {
    const r = await cli(['admin', 'user', 'list'], {
      ...ENV,
      MB_ADMIN_URL: 'http://admin.localhost:8787',
      MB_ADMIN_TOKEN: 'mba_x',
    });
    expect(r.err).toMatch(/must use https/);
  });
});

describe('admin: Ctrl-C at the secret prompt', () => {
  it('removes its listeners, leaves raw mode and pauses stdin', async () => {
    const raw: boolean[] = [];
    const stdin = Object.assign(new PassThrough(), {
      isTTY: true,
      setRawMode: (m: boolean): void => void raw.push(m),
    });
    const before = stdin.listenerCount('data');
    const pending = readSecret({ stdin: true }, {}, stdin, () => undefined);
    expect(stdin.listenerCount('data')).toBe(before + 1);
    stdin.write('\u0003');
    await expect(pending).rejects.toThrow(/Cancelled/);
    expect(stdin.listenerCount('data')).toBe(before);
    expect(stdin.listenerCount('end')).toBe(0);
    expect(stdin.listenerCount('error')).toBe(0);
    expect(raw).toEqual([true, false]);
    expect(stdin.isPaused()).toBe(true);
  });
});

describe('admin: user erase (against a stub of POST /users/:id/erase)', () => {
  const calls: string[] = [];
  let url = '';
  const server = createServer((req: IncomingMessage, res) => {
    calls.push(`${req.method} ${req.url}`);
    const send = (body: unknown): void => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url?.startsWith('/admin/api/v1/users?'))
      return send({
        items: [{ id: ID, name: 'Grace Member', email: 'grace@harbor-lane.example', role: 'member' }],
      });
    if (req.url === `/admin/api/v1/users/${ID}`)
      return send({ id: ID, name: 'Grace Member', email: 'grace@harbor-lane.example', role: 'member' });
    if (req.method === 'POST' && req.url === `/admin/api/v1/users/${ID}/erase`)
      return send({
        id: ID,
        name: 'Erased user',
        email: `erased-${ID}@erased.invalid`,
        role: 'member',
        disabledAt: 1,
      });
    if (req.method === 'POST' && req.url === `/admin/api/v1/users/${ID}/unbind`) {
      res.writeHead(204);
      return res.end();
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"error":{"code":"MB_NOT_FOUND","message":"x"}}');
  });
  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());
  const env = () => ({ ...ENV, MB_ADMIN_URL: url, MB_ADMIN_TOKEN: 'mba_stub' });

  it('user unbind posts to the unbind route by email and says so', async () => {
    calls.length = 0;
    const r = await cli(['admin', 'user', 'unbind', '--user', 'grace@harbor-lane.example'], env());
    expect(r.code).toBe(0);
    expect(calls.at(-1)).toBe(`POST /admin/api/v1/users/${ID}/unbind`);
    expect(r.out).toMatch(/Unbound/);
    expect((await cli(['admin', 'user', 'unbind'], env())).err).toMatch(/--user is required/);
  });

  it('with --yes erases by email and prints the user, as JSON on request', async () => {
    calls.length = 0;
    const r = await cli(
      ['admin', 'user', 'erase', '--user', 'grace@harbor-lane.example', '--yes', '--json'],
      env(),
    );
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ id: ID, name: 'Erased user' });
    expect(calls.at(-1)).toBe(`POST /admin/api/v1/users/${ID}/erase`);
  });
  it('asks for confirmation, and does nothing unless it is given', async () => {
    calls.length = 0;
    const no = await cli(['admin', 'user', 'erase', '--user', ID], env(), 'n\n');
    expect(no.code).toBe(2);
    expect(no.err).toMatch(/Erase grace@harbor-lane\.example/);
    expect(calls.some((c) => c.startsWith('POST'))).toBe(false);
    const yes = await cli(['admin', 'user', 'erase', '--user', ID], env(), 'y\n');
    expect(yes.code).toBe(0);
    expect(calls.at(-1)).toBe(`POST /admin/api/v1/users/${ID}/erase`);
  });
  it('needs --user, and refuses without a terminal or --yes', async () => {
    expect((await cli(['admin', 'user', 'erase', '--yes'], env())).err).toMatch(/--user is required/);
    const none = await cli(['admin', 'user', 'erase', '--user', ID], env());
    expect(none.code).toBe(2);
    expect(none.err).toMatch(/pass --yes/);
  });
});
