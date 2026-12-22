// SPDX-License-Identifier: Apache-2.0
// The OS keychain (ADR-0027): what reaches the tools, what never does, and where a stored key may be sent.
import { DEFAULT_TOKEN_URL } from '@mirakl-bridge/core';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { bindingFor, Keychain, KeychainError } from '../src/keychain/keychain.ts';
import { type CommandRequest, type CommandResult, spawnRunner } from '../src/keychain/runner.ts';
import { WINDOWS_SCRIPT } from '../src/keychain/windows-script.ts';
import { cli } from './cli-helpers.ts';
import { fakeKeychain, PARENT_ENV, PLATFORMS } from './fake-keychain.ts';

const SECRET = 'harbor-lane-shop-key-9f3c2a1b';
const URL_ = 'https://harbor-lane.mirakl.net';
const TEST_TOKEN_URL = 'https://auth-test.mirakl.net/oauth/token';

const api = bindingFor('api-key', URL_);

/** Every way the secret could be spelled outside standard input: itself, or inside the encoded item. */
const leaks = (text: string, secret = SECRET): boolean =>
  text.includes(secret) ||
  [0, 1, 2].some((offset) =>
    text.includes(Buffer.from(secret.slice(offset)).toString('base64url').slice(0, 24)),
  );

function failure(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('expected a failure');
}

const secretOf = (config: ReturnType<typeof loadConfig>, index = 0): string => {
  if (config.kind !== 'ready') throw new Error('not ready');
  const auth = config.connections[index]?.auth;
  if (auth === undefined) throw new Error('no connection');
  return auth.kind === 'oauth2' ? auth.clientSecret.reveal() : auth.secret.reveal();
};

describe.each(PLATFORMS)('keychain on %s', (platform) => {
  it('stores, reads and deletes, with the secret on standard input only', () => {
    const fake = fakeKeychain(platform);
    fake.keychain.write('shop', api, SECRET);
    expect(fake.keychain.release('shop', api).reveal()).toBe(SECRET);
    expect(fake.keychain.delete('shop')).toBe(true);
    expect(fake.keychain.delete('shop')).toBe(false);
    expect(fake.keychain.read('shop')).toBeUndefined();
    for (const call of fake.calls) {
      expect(leaks(call.args.join(' '))).toBe(false);
      expect(leaks(JSON.stringify(call.env))).toBe(false);
      expect(leaks(`${call.file} ${call.cwd}`)).toBe(false);
      // Nothing of ours reaches the child: no MB_* value, no other variable, no PATH to search.
      expect(JSON.stringify(call.env)).not.toMatch(/parent-env-secret|planted|MB_/);
      expect(call.file).toMatch(/^(\/|[A-Z]:\\)/);
    }
  });

  it('never repeats the secret or a tool’s output in an error', () => {
    const fake = fakeKeychain(platform);
    fake.keychain.write('shop', api, SECRET);
    const value = fake.items.get('shop') as string;
    for (const answer of [
      { status: 1, stdout: value, stderr: `${SECRET} ${value}` },
      { status: null, stdout: value, stderr: SECRET, failure: 'timeout' as const },
      { status: null, stderr: SECRET, failure: 'output' as const },
      // Succeeds, but the value read back is not ours.
      { status: 0, stdout: `${value}x` },
    ]) {
      fake.answer = answer;
      for (const run of [
        () => fake.keychain.write('shop', api, SECRET),
        () => fake.keychain.release('shop', api),
      ]) {
        const message = failure(run);
        expect(leaks(message)).toBe(false);
        expect(message).not.toContain(value.slice(0, 24));
      }
    }
  });

  it('says when the tool is missing or does not answer', () => {
    const fake = fakeKeychain(platform);
    fake.answer = { status: null, failure: 'missing' };
    expect(failure(() => fake.keychain.read('shop'))).toMatch(/missing|not installed|not found/);
    fake.answer = { status: null, failure: 'timeout' };
    expect(failure(() => fake.keychain.read('shop'))).toMatch(/prompt may be waiting/);
  });

  it('refuses an item it did not store, without quoting it', () => {
    const fake = fakeKeychain(platform);
    const encode = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url');
    for (const value of [
      SECRET,
      encode(SECRET),
      encode(null),
      encode({ v: 2, kind: 'api-key', instance: api.instance, secret: SECRET }),
      encode({ v: 1, kind: 'api-key', secret: SECRET }),
      encode({ v: 1, kind: 'oauth-client-secret', instance: api.instance, secret: SECRET }),
    ]) {
      fake.items.set('shop', value);
      const message = failure(() => fake.keychain.read('shop'));
      expect(message).toMatch(/not a key stored by mirakl-bridge/);
      expect(leaks(message)).toBe(false);
    }
  });

  it('refuses a name or secret that would need quoting', () => {
    const fake = fakeKeychain(platform);
    for (const name of ['', '-a', 'a b', 'a"b', 'a\nb', 'a;b', '../x', 'x'.repeat(65)])
      expect(() => fake.keychain.read(name)).toThrow(KeychainError);
    for (const secret of ['', 'two words', 'a\nb', 'a\u0000b', 'k'.repeat(4000)])
      expect(() => fake.keychain.write('shop', api, secret)).toThrow(KeychainError);
    expect(fake.calls).toHaveLength(0);
  });
});

describe('platform errors', () => {
  const read = (platform: 'darwin' | 'linux' | 'win32', status: number, stderr = ''): string => {
    const fake = fakeKeychain(platform);
    fake.answer = { status, stderr };
    return failure(() => fake.keychain.read('shop'));
  };

  it('macOS: locked and denied', () => {
    expect(read('darwin', 36)).toMatch(/locked/);
    expect(read('darwin', 128)).toMatch(/denied or the prompt was cancelled/);
    expect(read('darwin', 51)).toMatch(/denied/);
  });

  it('Linux: no session bus, no keyring, locked, dismissed', () => {
    for (const stderr of [
      'secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY',
      'secret-tool: The name org.freedesktop.secrets was not provided by any .service files',
      'secret-tool: Could not connect: No such file or directory',
    ])
      expect(read('linux', 1, stderr)).toMatch(/No Secret Service can be reached.*WSL/);
    expect(read('linux', 1, 'secret-tool: Cannot create an item in a locked collection')).toMatch(/locked/);
    expect(read('linux', 1, 'secret-tool: The prompt was dismissed')).toMatch(/dismissed/);
  });

  it('Linux: a locked keyring that answers a lookup with silence is not reported as a missing key', () => {
    const answers = [
      { status: 1, stdout: '', stderr: '' },
      { status: 0, stdout: '[/1]\nlabel = mirakl-bridge shop\n', stderr: 'locked' },
    ];
    const keychain = new Keychain({
      platform: 'linux',
      env: {},
      exists: () => true,
      run: () => answers.shift() ?? { status: 1, stdout: '', stderr: '' },
    });
    expect(() => keychain.read('shop')).toThrow(/keyring is locked/);
  });

  const linux = (run: (request: CommandRequest) => Partial<CommandResult>): Keychain =>
    new Keychain({
      platform: 'linux',
      env: {},
      exists: () => true,
      run: (request) => ({ status: 0, stdout: '', stderr: '', ...run(request) }),
    });

  it('Linux: a warning on a successful command is not an error', () => {
    const stderr = '(secret-tool:7): GLib-GIO-CRITICAL **: g_dbus_connection_signal_subscribe: locked';
    let value: string | undefined;
    const keychain = linux(({ args, input }) => {
      if (args[0] === 'store') value = input;
      if (args[0] === 'clear') value = undefined;
      if (args[0] === 'lookup') return value === undefined ? { status: 1 } : { stdout: value, stderr };
      return { stderr: args[0] === 'search' ? '' : stderr };
    });
    keychain.write('shop', api, SECRET);
    expect(keychain.release('shop', api).reveal()).toBe(SECRET);
    expect(keychain.delete('shop')).toBe(true);
    expect(keychain.read('shop')).toBeUndefined();
  });

  it.each([
    [{ status: 1 }, /secret-tool failed \(exit 1\)/],
    [{ status: 2, stderr: 'secret-tool: something else' }, /secret-tool failed \(exit 2\)/],
    [{ status: 1, stderr: 'secret-tool: Cannot autolaunch D-Bus' }, /No Secret Service/],
  ])('Linux: a failed search is not reported as a missing key (%o)', (search, message) => {
    const keychain = linux(({ args }) => (args[0] === 'search' ? search : { status: 1 }));
    expect(() => keychain.read('shop')).toThrow(message);
    expect(() => keychain.delete('shop')).toThrow(message);
  });

  it('Linux: finds secret-tool in system folders only, and the user’s bus when the client passes none', () => {
    const none = fakeKeychain('linux', { exists: () => false });
    expect(failure(() => none.keychain.read('shop'))).toMatch(/libsecret-tools/);
    expect(none.calls).toHaveLength(0);
    const fake = fakeKeychain('linux', { env: { HOME: '/home/casey', PATH: '/tmp/planted' } });
    fake.keychain.read('shop');
    expect(fake.calls[0]?.file).toBe('/usr/bin/secret-tool');
    expect(fake.calls[0]?.env).toEqual({
      HOME: '/home/casey',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
    });
  });

  it('Windows: a constant script, the standard PowerShell, and Windows errors by number', () => {
    const fake = fakeKeychain('win32', { env: { ...PARENT_ENV, SystemRoot: '\\\\host\\share' } });
    fake.keychain.write('shop', api, SECRET);
    const call = fake.calls[0];
    expect(call?.file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(call?.args).toContain('-NoProfile');
    expect(Buffer.from(call?.args.at(-1) as string, 'base64').toString('utf16le')).toBe(WINDOWS_SCRIPT);
    expect(read('win32', 3, 'win32=1312')).toMatch(/logon session/);
    expect(read('win32', 3, 'win32=1783')).toMatch(/Windows error 1783/);
    expect(read('win32', 1, 'Cannot add type')).toMatch(/constrained language mode/);
  });

  it('refuses other systems', () => {
    expect(() => new Keychain({ platform: 'freebsd' }).read('shop')).toThrow(/macOS, Windows and Linux/);
  });
});

describe('the command runner', () => {
  const node = (code: string, input = '', env: Record<string, string> = {}) =>
    spawnRunner({ file: process.execPath, args: ['-e', code], input, env, cwd: process.cwd() });

  it('passes standard input and only the given environment', () => {
    const r = node(
      'process.stdout.write(require("fs").readFileSync(0,"utf8") + "|" + (process.env.HOME ?? "") + "|" + (process.env.ONLY ?? ""))',
      'in',
      { ONLY: 'this' },
    );
    expect(r).toMatchObject({ status: 0, stdout: 'in||this' });
    expect(r.failure).toBeUndefined();
  });

  it('reports a missing tool and caps the output', () => {
    expect(
      spawnRunner({ file: '/no/such/tool', args: [], input: '', env: {}, cwd: process.cwd() }).failure,
    ).toBe('missing');
    expect(node('process.stdout.write("x".repeat(1 << 20))').failure).toBe('output');
  });
});

describe('a stored key is bound to where it was stored for', () => {
  const stored = () => {
    const fake = fakeKeychain('linux');
    fake.keychain.write('shop', api, SECRET);
    return fake;
  };
  const env = (url: string, extra: Record<string, string> = {}) => ({
    MB_URL: url,
    MB_API_KEY: 'keychain:shop',
    ...extra,
  });

  it('is released to the same instance however it is written', () => {
    for (const url of [URL_, `${URL_}/`, `${URL_}/api/`, 'https://HARBOR-LANE.mirakl.net:443/api'])
      expect(secretOf(loadConfig(env(url), undefined, stored().keychain))).toBe(SECRET);
  });

  it.each([
    'https://evil.example',
    'https://harbor-lane.mirakl.net.evil.example',
    'https://harbor-lane.mirakl.net@evil.example',
    'https://other.mirakl.net',
    'https://harbor-lane.mirakl.net:8443',
    'https://harbor-lane.mirakl.net/proxy',
    'http://harbor-lane.mirakl.net',
  ])('is not released to %s', (url) => {
    const fake = stored();
    const message = failure(() => loadConfig(env(url), undefined, fake.keychain));
    expect(message).toMatch(/stored for another instance|must use https|must not contain credentials/);
    expect(leaks(message)).toBe(false);
  });

  it('is not released as another kind of credential', () => {
    expect(() =>
      loadConfig({ MB_URL: URL_, MB_TOKEN: 'keychain:shop' }, undefined, stored().keychain),
    ).toThrow(/MB_TOKEN: .*another kind of credential/);
  });

  it('is not sent to a test endpoint', () => {
    const fake = stored();
    fake.calls.length = 0;
    expect(() =>
      loadConfig(env(URL_, { MB_TEST_ENDPOINT: 'http://127.0.0.1:9999' }), undefined, fake.keychain),
    ).toThrow(/never sent to MB_TEST_ENDPOINT/);
    expect(fake.calls).toHaveLength(0);
  });

  it('binds an OAuth client secret to the token URL too', () => {
    const fake = fakeKeychain('darwin');
    fake.keychain.write('op', bindingFor('oauth-client-secret', URL_, TEST_TOKEN_URL), SECRET);
    const oauth = { MB_URL: URL_, MB_OAUTH_CLIENT_ID: 'support', MB_OAUTH_CLIENT_SECRET: 'keychain:op' };
    expect(
      secretOf(loadConfig({ ...oauth, MB_OAUTH_TOKEN_URL: TEST_TOKEN_URL }, undefined, fake.keychain)),
    ).toBe(SECRET);
    for (const tokenUrl of [DEFAULT_TOKEN_URL, 'https://login.mirakl.net/oauth/token'])
      expect(() => loadConfig({ ...oauth, MB_OAUTH_TOKEN_URL: tokenUrl }, undefined, fake.keychain)).toThrow(
        /another OAuth token URL/,
      );
    expect(() => loadConfig(oauth, undefined, fake.keychain)).toThrow(/another OAuth token URL/);
  });
});

describe('configuration', () => {
  const yaml = `
connections:
  operator:
    url: https://harbor-lane.mirakl.net
    oauth: { clientId: support, clientSecret: "keychain:op" }
  shop:
    url: https://harbor-lane.mirakl.net
    apiKey: \${SHOP_KEY}
  token:
    url: https://harbor-lane.mirakl.net
    token: keychain:bearer
`;
  const stored = () => {
    const fake = fakeKeychain('win32');
    fake.keychain.write('op', bindingFor('oauth-client-secret', URL_, DEFAULT_TOKEN_URL), `${SECRET}-op`);
    fake.keychain.write('shop', api, `${SECRET}-shop`);
    fake.keychain.write('bearer', bindingFor('token', URL_), `${SECRET}-bearer`);
    return fake;
  };
  const file = (env: Record<string, string>, text: string, keychain: Keychain) =>
    loadConfig({ MB_CONFIG: '/c.yaml', ...env }, () => text, keychain);

  it('takes references in a file, written there or held in a variable', () => {
    const c = file({ SHOP_KEY: 'keychain:shop' }, yaml, stored().keychain);
    expect([0, 1, 2].map((i) => secretOf(c, i))).toEqual(
      ['op', 'shop', 'bearer'].map((n) => `${SECRET}-${n}`),
    );
  });

  it('refuses a file that points a stored key at another host', () => {
    const moved = yaml.replace(
      /url: https:\/\/harbor-lane\.mirakl\.net\n {4}token/,
      'url: https://evil.example\n    token',
    );
    expect(() => file({ SHOP_KEY: 'x' }, moved, stored().keychain)).toThrow(
      /connections\.token\.token: .*another instance/,
    );
  });

  it('keeps the other rules: one credential, no literal secret, known names', () => {
    const { keychain } = stored();
    expect(() =>
      loadConfig({ MB_URL: URL_, MB_API_KEY: 'keychain:shop', MB_TOKEN: 'x' }, undefined, keychain),
    ).toThrow(/only one credential/);
    expect(() =>
      loadConfig({ MB_URL: URL_, MB_API_KEY: 'keychain:shop', MB_KEYCHAIN: 'x' }, undefined, keychain),
    ).toThrow(/Unknown setting MB_KEYCHAIN/);
    expect(() => file({ SHOP_KEY: 'x' }, yaml.replace('keychain:bearer', 'literal'), keychain)).toThrow(
      /never the secret/,
    );
    expect(() => loadConfig({ MB_URL: URL_, MB_API_KEY: 'keychain:' }, undefined, keychain)).toThrow(
      /has a name of/,
    );
    expect(() => loadConfig({ MB_URL: URL_, MB_API_KEY: 'keychain:nothing' }, undefined, keychain)).toThrow(
      /no key "nothing".*keychain store nothing/,
    );
  });

  it('runs no process unless a reference is used', () => {
    const fake = fakeKeychain('linux');
    loadConfig({ MB_URL: URL_, MB_API_KEY: SECRET }, undefined, fake.keychain);
    loadConfig({}, undefined, fake.keychain);
    const reference = '"$' + '{SHOP_KEY}"';
    file({ SHOP_KEY: 'plain' }, yaml.replace(/"?keychain:\w+"?/g, reference), fake.keychain);
    expect(fake.calls).toHaveLength(0);
  });
});

describe('mirakl-bridge keychain', () => {
  it('routes through main and explains itself', async () => {
    const help = await cli(['keychain', 'help'], {});
    expect(help.code).toBe(0);
    expect(help.out).toContain('keychain store <name> --url');
  });

  it('refuses a secret on the command line and does not repeat it', async () => {
    for (const args of [
      ['keychain', 'store', 'shop', SECRET, '--url', URL_],
      ['keychain', 'store', 'shop', '--url', URL_, `--secret=${SECRET}`],
      ['keychain', 'store', 'shop', '--url', URL_, `--api-key=${SECRET}`],
    ]) {
      const r = await cli(args, {});
      expect(r.code).toBe(2);
      expect(leaks(r.out + r.err)).toBe(false);
    }
  });

  const run = async (
    fake: ReturnType<typeof fakeKeychain>,
    args: string[],
    env: Record<string, string> = {},
    stdin?: string,
  ) => {
    const { runKeychain } = await import('../src/keychain/command.ts');
    const { Readable } = await import('node:stream');
    const out: string[] = [];
    const code = await runKeychain(
      args,
      {
        env,
        out: (t) => out.push(t),
        err: (t) => out.push(t),
        stdin: stdin === undefined ? undefined : Readable.from([stdin]),
      },
      fake.keychain,
    );
    return { code, text: out.join('\n') };
  };

  it('stores from standard input or a variable, checks and deletes, never printing the secret', async () => {
    const fake = fakeKeychain('linux');
    const texts: string[] = [];
    const step = async (...p: Parameters<typeof run> extends [unknown, ...infer R] ? R : never) => {
      const r = await run(fake, ...p);
      texts.push(r.text);
      return r;
    };
    expect((await step(['store', 'shop', '--url', URL_], {}, `${SECRET}\n`)).code).toBe(0);
    expect((await step(['check', 'shop'])).text).toContain(`api-key for ${URL_}/api`);
    expect(
      (
        await step(['store', 'op', '--url', URL_, '--kind', 'oauth-client-secret', '--secret-env', 'S'], {
          S: SECRET,
        })
      ).code,
    ).toBe(0);
    expect((await step(['check', 'op'])).text).toContain(`token URL ${DEFAULT_TOKEN_URL}`);
    expect((await step(['delete', 'shop'])).code).toBe(0);
    expect((await step(['delete', 'shop'])).code).toBe(1);
    expect((await step(['check', 'shop'])).code).toBe(1);
    expect(leaks(texts.join('\n'))).toBe(false);
  });

  it('refuses bad input before touching the keychain', async () => {
    const fake = fakeKeychain('linux');
    for (const args of [
      ['store', 'shop'],
      ['store', 'shop', '--url', 'http://harbor-lane.mirakl.net'],
      ['store', 'shop', '--url', URL_, '--kind', 'password'],
      ['store', 'shop', '--url', URL_, '--token-url', TEST_TOKEN_URL],
      ['store', 'op', '--url', URL_, '--kind', 'oauth-client-secret', '--token-url', 'https://evil.example'],
      ['check'],
      ['show', 'shop'],
    ])
      expect((await run(fake, args, {}, `${SECRET}\n`)).code).toBeGreaterThan(0);
    expect(fake.calls).toHaveLength(0);
  });
});
