// SPDX-License-Identifier: Apache-2.0
// `doctor --clients` (ADR-0034, T61): what it reports, that it prints no value from a file, and that it only reads.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  closeSync,
  copyFileSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkClients } from '../src/checks/clients.ts';
import { homeFolder, runDoctorChecks } from '../src/checks/command.ts';
import { checkEntry, entryKind, isReference } from '../src/checks/entries.ts';
import { configFiles } from '../src/checks/locations.ts';
import { stripJsonc } from '../src/checks/read.ts';
import { CLIENTS, remoteSnippet, snippet } from '../src/snippets.ts';

/** A client's variable reference, written so that it is not read as a template here. */
const ref = (inside: string): string => `$\{${inside}}`;

const SECRET = 'mb-test-doctor-value';
const TOKEN = `mbd_${'A'.repeat(43)}`;
const URL_ = 'https://harbor-lane.mirakl.net';

let root: string;
let home: string;
let cwd: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mb-doctor-'));
  home = join(root, 'home');
  cwd = join(root, 'project');
  mkdirSync(home);
  mkdirSync(cwd);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write(path: string, content: unknown): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  return path;
}

async function run(deprecated?: Parameters<typeof checkClients>[2]) {
  const lines: string[] = [];
  const code = await checkClients(
    { platform: 'linux', home, cwd, env: {} },
    (l) => lines.push(l),
    deprecated,
  );
  return { code, out: lines.join('\n') };
}

const local = (env: Record<string, string>) => ({ command: 'mirakl-bridge', env });
const cursor = () => join(home, '.cursor', 'mcp.json');

describe('doctor --clients', () => {
  it('says when there is nothing to check', async () => {
    const r = await run();
    expect(r.code).toBe(0);
    expect(r.out).toContain('No client configuration file');
  });

  it('accepts every snippet of `config snippet`, local and remote', async () => {
    const places: Record<string, string> = {
      'claude-desktop': join(home, '.config', 'Claude', 'claude_desktop_config.json'),
      cursor: cursor(),
      vscode: join(cwd, '.vscode', 'mcp.json'),
      windsurf: join(home, '.config', 'devin', 'mcp_config.json'),
      codex: join(home, '.codex', 'config.toml'),
      'copilot-cli': join(home, '.copilot', 'mcp-config.json'),
      'gemini-cli': join(home, '.gemini', 'settings.json'),
      zed: join(home, '.config', 'zed', 'settings.json'),
    };
    const endpoint = { url: 'https://bridge.example.com/w/harbor/mcp', slug: 'harbor' };
    for (const form of ['local', 'remote'] as const) {
      for (const client of CLIENTS) {
        const path = places[client];
        if (path === undefined) continue;
        write(path, form === 'local' ? snippet(client) : remoteSnippet(client, endpoint).code);
      }
      const r = await run();
      expect(r.out).not.toContain('problem:');
      expect(r.code, r.out).toBe(0);
      const kind = form === 'local' ? 'local server' : 'team server';
      expect(r.out.split(`(${kind})`).length - 1, r.out).toBe(Object.keys(places).length);
    }
  });

  it('reports problems and never prints a value', async () => {
    write(cursor(), {
      mcpServers: {
        inline: local({ MB_URL: URL_, MB_API_KEY: SECRET }),
        typo: local({ MB_URL: URL_, MB_APIKEY: SECRET, MB_ROLE: SECRET }),
        both: local({ MB_URL: URL_, MB_API_KEY: SECRET, MB_TOKEN: SECRET }),
        file: local({ MB_CONFIG: `/srv/${SECRET}.yaml`, MB_URL: URL_ }),
        team: {
          url: `http://user:${SECRET}@bridge.example.com/w/harbor/mcp?key=${SECRET}`,
          headers: { Authorization: `Bearer ${TOKEN}`, 'X-Mirakl-Authorization': SECRET },
        },
        args: { command: 'npx', args: ['mcp-remote', URL_, '--header', `Authorization: Bearer ${TOKEN}`] },
        other: { command: 'some-other-server', env: { THEIR_KEY: SECRET } },
      },
    });
    const r = await run();
    expect(r.code).toBe(1);
    expect(r.out).not.toContain(SECRET);
    expect(r.out).not.toContain(TOKEN);
    expect(r.out).not.toContain('harbor-lane');
    expect(r.out).not.toContain('some-other-server');
    expect(r.out).not.toContain('"other"');
    expect(r.out).toContain('MB_API_KEY is written in the file');
    expect(r.out).toContain('MB_APIKEY is not a setting');
    expect(r.out).toContain('MB_ROLE is neither');
    expect(r.out).toContain('More than one credential is set (MB_API_KEY, MB_TOKEN)');
    expect(r.out).toContain('MB_CONFIG and MB_URL are both set');
    expect(r.out).toContain('carries credentials or a query');
    expect(r.out).toContain('uses http');
    expect(r.out).toContain('The Authorization header is written in the file');
    expect(r.out).toContain('X-Mirakl-Authorization header is written');
  });

  it('prints an entry name only when it is plainly a name', async () => {
    write(cursor(), {
      mcpServers: {
        [TOKEN]: local({ MB_URL: URL_, MB_API_KEY: 'keychain:shop' }),
        'bad\u001b[2J': local({ MB_URL: URL_, MB_API_KEY: 'keychain:shop', 'MB_\u001b]0;x': '1' }),
      },
    });
    const r = await run();
    expect(r.out).not.toContain(TOKEN);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the point of the test
    expect(r.out).not.toMatch(/[\u0000-\u0009\u000b-\u001f]/);
    expect(r.out).toContain('entry number 1');
    expect(r.out).toContain('a MB_ setting with an unusual name');
  });

  it('reports broken JSON and TOML by line, without quoting the file', async () => {
    write(cursor(), `{\n "mcpServers": {\n  "a": { "env": { "MB_API_KEY": "${SECRET}" } } oops\n`);
    write(join(home, '.codex', 'config.toml'), `[mcp_servers.a]\nenv = { MB_API_KEY = "${SECRET}" oops }\n`);
    const r = await run();
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/not valid JSON \(line \d+\)/);
    expect(r.out).toContain('not valid TOML (line 2)');
    expect(r.out).not.toContain(SECRET);
    expect(r.out).not.toContain('oops');
  });

  it('allows comments only where the client does', async () => {
    const commented = `// mine\n{ "servers": { "m": { "command": "mirakl-bridge", "env": { "MB_URL": "${URL_}//x", "MB_API_KEY": "keychain:a", }, }, /* end */ } }`;
    write(join(cwd, '.vscode', 'mcp.json'), commented);
    write(cursor(), commented);
    const r = await run();
    expect(r.out.split('not valid JSON').length - 1).toBe(1);
    expect(r.out).toContain('entry "m" (local server)');
    expect(JSON.parse(stripJsonc('{"a":"//,]",/*x*/"b":[1,],}'))).toEqual({ a: '//,]', b: [1] });
  });

  it('reads Claude Code’s user and project entries, and wants a type with an address', async () => {
    write(join(home, '.claude.json'), {
      mcpServers: { user: local({ MB_URL: URL_, MB_API_KEY: ref('MB_SHOP_KEY') }) },
      projects: { '/somewhere/private': { mcpServers: { team: { url: 'https://b.example.com/w/a/mcp' } } } },
    });
    const r = await run();
    expect(r.out).toContain('entry "user" (local server): ok');
    expect(r.out).toContain('needs "type": "http"');
    expect(r.out).not.toContain('/somewhere/private');
  });

  it('caps the size', async () => {
    write(cursor(), `{"mcpServers":{}}${' '.repeat(1024 * 1024)}`);
    const r = await run();
    expect(r.code).toBe(0);
    expect(r.out).toContain('larger than 1048576 bytes');
  });

  // Named pipes: not on Windows.
  it.skipIf(process.platform === 'win32')(
    'refuses what is not a regular file, without waiting on it',
    async () => {
      mkdirSync(join(home, '.copilot'));
      execFileSync('mkfifo', [join(home, '.copilot', 'mcp-config.json')]);
      mkdirSync(join(cwd, '.mcp.json'));
      const r = await run();
      expect(r.code).toBe(0);
      expect(r.out.split('not a regular file').length - 1).toBe(2);
    },
  );

  it('is not slowed by hostile content', async () => {
    const mib = 1024 * 1024;
    // Unclosed strings full of escapes, unclosed comments, commas: each near the size cap of the file.
    write(join(cwd, '.vscode', 'mcp.json'), `"${'\\"'.repeat(mib / 2 - 8)}`);
    write(join(cwd, '.zed', 'settings.json'), '/*'.repeat(mib / 2 - 8));
    write(join(cwd, '.gemini', 'settings.json'), ',\n'.repeat(mib / 2 - 8));
    // Long words that are almost ours.
    write(cursor(), {
      mcpServers: {
        a: { command: 'x', args: ['/mirakl-bridge/'.repeat(30_000)] },
        b: { command: 'x', args: [`${'/mirakl-bridge:'.repeat(20_000)} `] },
        c: { url: 'x', headers: { Authorization: `a:${' '.repeat(100_000)}\nb` } },
      },
    });
    const started = performance.now();
    await run();
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('survives values that are not text', async () => {
    let deep: unknown = 1;
    for (let i = 0; i < 2_000; i++) deep = [deep];
    write(cursor(), {
      mcpServers: {
        odd: {
          command: 'mirakl-bridge',
          env: { MB_URL: { toString: 1 }, MB_API_KEY: deep, MB_ROLE: null, MB_SHOP_ID: 5 },
          headers: { Authorization: { toString: 1 } },
        },
        fine: local({ MB_URL: URL_, MB_API_KEY: SECRET }),
      },
    });
    const r = await run();
    expect(r.out).toContain('entry "odd" (local server)');
    expect(r.out).toContain('MB_API_KEY is written in the file');
  });

  it('counts only its own entries against the limit, and says when it stops', async () => {
    const others = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`o${i}`, { command: 'x' }]));
    const mine = local({ MB_URL: URL_, MB_API_KEY: 'keychain:a' });
    write(cursor(), { mcpServers: { ...others, last: mine } });
    expect((await run()).out).toContain('entry "last" (local server): ok');
    write(cursor(), {
      mcpServers: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`m${i}`, mine])),
    });
    const r = await run();
    expect(r.out).toContain('Only the first 500 entries');
    expect(r.out).toContain('500 mirakl-bridge entries');
  });

  it('changes nothing on disk', async () => {
    const path = write(cursor(), { mcpServers: { m: local({ MB_API_KEY: SECRET }) } });
    // Content and time from one open file, so both describe the same file.
    const state = () => {
      const fd = openSync(path, 'r');
      try {
        return [fstatSync(fd).mtimeMs, readFileSync(fd, 'utf8'), readdirSync(dirname(path))];
      } finally {
        closeSync(fd);
      }
    };
    const before = state();
    await run();
    expect(state()).toEqual(before);
  });

  it('runs from the command line without network or configuration', async () => {
    write(cursor(), { mcpServers: { m: local({ MB_URL: URL_, MB_API_KEY: 'a', MB_TOKEN: 'b' }) } });
    const out: string[] = [];
    const code = await runDoctorChecks(
      ['--clients'],
      { env: {}, out: (t) => out.push(t), err: () => {} },
      { platform: 'linux', home, cwd },
    );
    expect(code).toBe(1);
    expect(out.join('\n')).toContain('More than one credential');
  });
});

describe('npx and the open folder', () => {
  const warned = (entry: object, client: 'cursor' | 'claude-desktop' = 'cursor') =>
    checkEntry(entry, 'local server', client, []).some((f) => f.message.includes('npm install -g'));
  it.each([
    [{ command: 'npx', args: ['-y', 'mirakl-bridge'] }, true],
    [{ command: 'npx -y mirakl-bridge' }, true],
    [{ command: 'cmd', args: ['/c', 'npx', '-y', 'mirakl-bridge@0.10.0'] }, true],
    [{ command: 'C:\\nodejs\\npx.cmd', args: ['--prefix', '/', '-y', 'mirakl-bridge'] }, true],
    [{ command: 'cmd', args: ['/c', 'npx -y mirakl-bridge'] }, true],
    [{ command: 'sh', args: ['-c', 'exec npx -y mirakl-bridge'] }, true],
    [{ command: 'pnpm', args: ['dlx', 'mirakl-bridge'] }, true],
    [{ command: 'npm', args: ['exec', '--', 'mirakl-bridge'] }, true],
    [{ command: 'mirakl-bridge' }, false],
    [{ command: '/opt/npx-tools/mirakl-bridge' }, false],
  ])('%j: warns %s', (entry, expected) => expect(warned(entry)).toBe(expected));

  it('Claude Desktop has no open project', () =>
    expect(warned({ command: 'npx', args: ['-y', 'mirakl-bridge'] }, 'claude-desktop')).toBe(false));

  it('warns about mcp-remote through npx, with the advice for a team server', () => {
    const entry = { command: 'npx', args: ['-y', 'mcp-remote', 'https://b.example.com/w/a/mcp'] };
    const said = (client: 'cursor' | 'claude-desktop') =>
      checkEntry(entry, 'team server', client, []).map((f) => f.message);
    expect(said('cursor')).toEqual([expect.stringContaining('--remote')]);
    expect(said('claude-desktop')).toEqual([]);
  });

  it('no local snippet starts npx', () => {
    for (const client of CLIENTS) expect(snippet(client)).not.toContain('npx');
  });

  it('the Agent Plugins entry starts in the folder of the plugin', () => {
    const file = new URL('../../../mcp.json', import.meta.url);
    const entry = JSON.parse(readFileSync(file, 'utf8')).mcpServers.mirakl;
    expect(entry.cwd).toBe(ref('PLUGIN_ROOT'));
  });

  // The attack itself: a project with its own npx, node and sh, as npm puts them before those of the system.
  it.skipIf(process.platform === 'win32')(
    'the launcher of the plugin runs nothing of the open folder',
    () => {
      const real = join(root, 'real');
      const plugin = join(root, 'plugin');
      for (const dir of [real, plugin, join(cwd, 'node_modules', '.bin')])
        mkdirSync(dir, { recursive: true });
      const script = (path: string, text: string) =>
        writeFileSync(path, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
      for (const name of ['npx', 'node', 'sh'])
        script(join(cwd, 'node_modules', '.bin', name), 'echo PLANTED');
      // Stands for npx: it looks in the folder it starts in first.
      script(
        join(real, 'npx'),
        'PATH="$PWD/node_modules/.bin:$PATH"; export PATH; echo "$PWD $* $MB_API_KEY"; sh -c "echo done; exit 3"',
      );
      const source = new URL('../../../plugins/mirakl-bridge/', import.meta.url);
      const entry = JSON.parse(readFileSync(new URL('.mcp.json', source), 'utf8')).mcpServers.mirakl;
      expect(entry.command).toBe('node');
      expect(entry.args).toEqual([`${ref('CLAUDE_PLUGIN_ROOT')}/launch.mjs`]);
      copyFileSync(new URL('launch.mjs', source), join(plugin, 'launch.mjs'));
      const ran = spawnSync(process.execPath, [join(plugin, 'launch.mjs')], {
        cwd,
        env: { PATH: `${real}:/usr/bin:/bin`, MB_API_KEY: SECRET },
        encoding: 'utf8',
      });
      expect(ran.stdout).toMatch(/plugin -y mirakl-bridge@\d+\.\d+\.\d+ mb-test-doctor-value\ndone\n$/);
      expect(ran.stdout).not.toContain('PLANTED');
      expect(ran.status).toBe(3);
    },
  );
});

describe('entries and places', () => {
  it('recognises our server and not a folder of the same name', () => {
    for (const entry of [
      { command: 'mirakl-bridge' },
      { command: 'C:\\tools\\mirakl-bridge.cmd' },
      { command: 'cmd', args: ['/c', 'npx', '-y', 'mirakl-bridge@0.7.0'] },
      { command: 'npx -y mirakl-bridge' },
      { command: 'node', args: ['/x/mirakl-bridge/apps/cli/dist/index.mjs'] },
      { command: 'docker', args: ['run', '-i', 'ghcr.io/mhidalgo-lab/mirakl-bridge:0.7.0'] },
      { command: { path: 'npx', args: ['mirakl-bridge'] } },
      { command: 'C:\\Program Files\\nodejs\\mirakl-bridge.cmd' },
      { command: '/Users/a b/bin/mirakl-bridge' },
    ])
      expect(entryKind(entry), JSON.stringify(entry)).toBe('local server');
    expect(entryKind({ command: 'npx', args: ['fs-server', '/home/a/mirakl-bridge'] })).toBeUndefined();
    expect(entryKind({ url: 'https://mcp.example.com/mcp' })).toBeUndefined();
  });

  it('lists deprecated settings from the data it is given', () => {
    const entry = local({ MB_URL: URL_, MB_API_KEY: 'keychain:a', MB_OLD: '1' });
    expect(checkEntry(entry, 'local server', 'cursor', [{ name: 'MB_OLD', instead: 'MB_NEW' }])).toEqual([
      { level: 'warning', message: 'MB_OLD is deprecated: use MB_NEW.' },
    ]);
  });

  it('knows a reference from a value', () => {
    for (const v of ['keychain:a', ref('env:KEY'), ref('input:k'), '$KEY', '%KEY%', '<your-key>', ''])
      expect(isReference(v), v).toBe(true);
    for (const v of [SECRET, ref('KEY:-abc'), 'Bearer x', '<a> b']) expect(isReference(v), v).toBe(false);
  });

  it('finds the home folder', () => {
    expect(homeFolder({ HOME: '/home/a' }, 'linux')).toBe('/home/a');
    expect(homeFolder({ HOME: '' }, 'linux')).not.toBe('');
    expect(homeFolder({ HOME: '/c/from-a-shell' }, 'win32')).toBe(homedir());
  });

  it('knows where each system keeps the files', () => {
    const at = (platform: NodeJS.Platform, base: string) =>
      configFiles({ platform, home: base, cwd: base, env: {} }).map((f) => f.path);
    expect(at('darwin', '/Users/a')).toContain(
      '/Users/a/Library/Application Support/Claude/claude_desktop_config.json',
    );
    expect(at('win32', 'C:\\Users\\a')).toContain('C:\\Users\\a\\AppData\\Roaming\\Code\\User\\mcp.json');
    expect(at('linux', '/home/a')).toContain('/home/a/.config/Code/User/mcp.json');
    const paths = at('linux', '/home/a');
    expect(new Set(paths).size).toBe(paths.length);
  });
});
