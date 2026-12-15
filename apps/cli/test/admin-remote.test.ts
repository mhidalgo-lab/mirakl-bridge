// SPDX-License-Identifier: Apache-2.0
// `admin` against a running server (`serve` in process, on loopback), and the secret-handling rules of every command.
import { Readable } from 'node:stream';
import { createLogger } from '@mirakl-bridge/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { type ServeHandle, startServe } from '../src/serve/index.ts';
import { cli, freePort, INSTANCE_URL, OPERATOR_KEY, type Scratch, scratch, seed } from './cli-helpers.ts';
import { type FakeHttpServer, serveFake } from './fake-server.ts';

let upstream: FakeHttpServer;
let s: Scratch;
let server: ServeHandle;
let adminToken = '';
let remote: Record<string, string> = {};

beforeAll(async () => {
  upstream = await serveFake(new FakeMirakl());
  s = scratch(upstream.endpoint);
  ({ adminToken } = await seed(s.env));
  const port = await freePort();
  server = await startServe(
    { ...s.env, MB_PUBLIC_URL: `http://127.0.0.1:${port}`, MB_LISTEN: `127.0.0.1:${port}` },
    { logger: createLogger({ level: 'error' }) },
  );
  // The remote client has no database or master key: only the address and the token.
  remote = { PATH: s.env['PATH'] as string, MB_ADMIN_URL: server.publicUrl, MB_ADMIN_TOKEN: adminToken };
});

afterAll(async () => {
  await server.close();
  await upstream.close();
  s.cleanup();
});

describe('admin: remote target', () => {
  it('lists and changes things through /admin/api/v1 with the same JSON', async () => {
    const list = await cli(['admin', 'workspace', 'list', '--json'], remote);
    expect(list.code).toBe(0);
    expect(list.json().items[0]).toMatchObject({ slug: 'harbor', mode: 'stored' });
    const added = await cli(
      ['admin', 'user', 'add', '--name', 'Heidi Member', '--email', 'heidi@harbor-lane.example', '--json'],
      remote,
    );
    expect(added.code).toBe(0);
    expect(added.json()).toMatchObject({ email: 'heidi@harbor-lane.example', role: 'member' });
    const token = await cli(
      [
        'admin',
        'token',
        'create',
        '--user',
        'grace@harbor-lane.example',
        '--workspace',
        'harbor',
        '--name',
        'remote',
        '--token-only',
      ],
      remote,
    );
    expect(token.out).toMatch(/^mbd_/);
    // The server's audit holds the remote mutation, made with the admin token.
    const audit = (await cli(['admin', 'audit', 'list', '--json'], remote)).json();
    expect(
      audit.items.some(
        (r: { action: string; tokenId?: string }) => r.action === 'user.create' && r.tokenId !== undefined,
      ),
    ).toBe(true);
    // The server's own policy and validation apply.
    const bad = await cli(
      ['admin', 'instance', 'add', '--name', 'x', '--url', 'http://harbor.mirakl.net'],
      remote,
    );
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/MB_INPUT_INVALID/);
  });

  it('sends a credential secret only in the request body, from stdin', async () => {
    const r = await cli(
      [
        'admin',
        'credential',
        'add',
        '--instance',
        'harbor',
        '--name',
        'second',
        '--role',
        'operator',
        '--secret-stdin',
        '--json',
      ],
      remote,
      `${OPERATOR_KEY}\n`,
    );
    expect(r.code).toBe(0);
    expect(r.out + r.err).not.toContain(OPERATOR_KEY);
    expect(r.json().validation.status).toBe('ok');
    const rotated = await cli(
      ['admin', 'credential', 'rotate-secret', 'second', '--secret-env', 'NEW_KEY', '--json'],
      { ...remote, NEW_KEY: OPERATOR_KEY },
    );
    expect(rotated.code).toBe(0);
    expect(rotated.out + rotated.err).not.toContain(OPERATOR_KEY);
  });

  it('answers a wrong token with the API error and exit code 1', async () => {
    const r = await cli(['admin', 'user', 'list'], {
      ...remote,
      MB_ADMIN_TOKEN: 'mba_wrongwrongwrongwrongwrongwrongwrongwrongwro',
    });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/Authentication failed\. \(MB_UNAUTHENTICATED\)/);
    expect(r.out).toBe('');
  });

  it('requires https except for loopback, both variables, and refuses local-only commands', async () => {
    const http = await cli(['admin', 'user', 'list'], {
      ...remote,
      MB_ADMIN_URL: 'http://admin.example.com',
    });
    expect(http.err).toMatch(/MB_ADMIN_URL must use https/);
    const half = await cli(['admin', 'user', 'list'], { PATH: '', MB_ADMIN_URL: server.publicUrl });
    expect(half.err).toMatch(/Set both MB_ADMIN_URL and MB_ADMIN_TOKEN/);
    const forced = await cli(['admin', 'user', 'list', '--remote'], { PATH: '' });
    expect(forced.err).toMatch(/remote target needs MB_ADMIN_URL/);
    expect(
      (await cli(['admin', 'init', '--remote', '--name', 'x', '--email', 'x@y.example'], remote)).code,
    ).toBe(2);
    expect((await cli(['admin', 'user', 'list', '--remote', '--local'], remote)).code).toBe(2);
    const unreachable = await cli(['admin', 'user', 'list'], {
      ...remote,
      MB_ADMIN_URL: 'http://127.0.0.1:1',
    });
    expect(unreachable.code).toBe(1);
    expect(unreachable.err).toMatch(/could not be reached/);
    // --local ignores the remote variables and opens the database instead.
    const local = await cli(['admin', 'user', 'list', '--local', '--json'], { ...s.env, ...remote });
    expect(local.code).toBe(0);
  });
});

describe('admin: secrets never come from argv', () => {
  it('refuses secret-looking flags, in both spellings, and says what to use', async () => {
    for (const flag of [
      '--secret=abc12345',
      '--secret',
      '--api-key',
      '--token=mbd_x',
      '--password=x',
      '--client-secret=x',
      '--key=x',
    ]) {
      const r = await cli(
        [
          'admin',
          'credential',
          'add',
          '--instance',
          'harbor',
          '--name',
          'x',
          '--role',
          'seller',
          flag,
          'abc12345',
        ],
        s.env,
      );
      expect(r.code, flag).toBe(2);
      expect(r.err, flag).toMatch(/never read from the command line.*--secret-stdin.*--secret-env NAME/);
      expect(r.err, flag).not.toContain('abc12345');
    }
    // Names that only look similar are other options.
    expect(
      (
        await cli(
          [
            'admin',
            'instance',
            'add',
            '--name',
            'x',
            '--url',
            INSTANCE_URL,
            '--token-url',
            'https://auth.mirakl.net/oauth/token',
          ],
          s.env,
        )
      ).code,
    ).not.toBe(2);
  });

  it('needs exactly one source, and names the variable rather than reading a value from the flag', async () => {
    const base = ['admin', 'credential', 'add', '--instance', 'harbor', '--name', 'x', '--role', 'operator'];
    expect((await cli(base, s.env)).err).toMatch(/A secret is needed: pass --secret-stdin/);
    expect((await cli([...base, '--secret-stdin', '--secret-env', 'X'], s.env, 'a\n')).err).toMatch(
      /not both/,
    );
    expect((await cli([...base, '--secret-env', 'MISSING_VAR'], s.env)).err).toMatch(
      /MISSING_VAR: that environment variable is not set/,
    );
    expect((await cli([...base, '--secret-env', OPERATOR_KEY], s.env)).err).toMatch(
      /takes the NAME of an environment variable/,
    );
    expect((await cli([...base, '--secret-stdin'], s.env, '\n')).err).toMatch(/No secret was read/);
    expect((await cli(['admin', 'credential', 'rotate-secret', 'second'], s.env)).err).toMatch(
      /A secret is needed/,
    );
  });

  it('reads one line from a terminal without echo', async () => {
    const tty = Object.assign(new Readable({ read() {} }), {
      isTTY: true,
      raw: [] as boolean[],
      setRawMode(m: boolean) {
        this.raw.push(m);
      },
    });
    const run = cli(
      [
        'admin',
        'credential',
        'add',
        '--instance',
        'harbor',
        '--name',
        'typed',
        '--role',
        'operator',
        '--secret-stdin',
        '--json',
      ],
      s.env,
      tty,
    );
    setTimeout(() => tty.push(Buffer.from(`${OPERATOR_KEY}x\u007f\r`)), 50);
    const r = await run;
    expect(r.code, r.err).toBe(0);
    expect(tty.raw).toEqual([true, false]);
    expect(r.err).toMatch(/Secret \(input is hidden\)/);
    expect(r.out + r.err).not.toContain(OPERATOR_KEY);
  });

  it('shows a token once: on stdout, never on stderr, and not again', async () => {
    const r = await cli(
      [
        'admin',
        'token',
        'create',
        '--user',
        'grace@harbor-lane.example',
        '--workspace',
        'harbor',
        '--name',
        'phone',
      ],
      s.env,
    );
    const token = /(mbd_[A-Za-z0-9_-]{43})/.exec(r.out)?.[1] as string;
    expect(r.out).toMatch(/Token \(shown once/);
    expect(r.err).not.toContain(token);
    const after = [
      await cli(['admin', 'token', 'list'], s.env),
      await cli(['admin', 'token', 'list', '--json'], s.env),
      await cli(['admin', 'audit', 'list', '--json'], s.env),
    ];
    for (const a of after) expect(a.out + a.err).not.toContain(token);
  });
});
