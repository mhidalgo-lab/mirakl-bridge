// SPDX-License-Identifier: Apache-2.0
// pnpm cf:setup against a fake wrangler: nothing here reaches Cloudflare.
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SCHEDULE_CRON } from '../../apps/worker/src/crons.ts';
import { parseJsonc, runSetup, type SetupDeps, SetupError, type SetupOptions } from '../cf/setup.ts';
import type { WranglerResult, WranglerRunner } from '../cf/wrangler.ts';

const DB_ID = '11111111-2222-3333-4444-555555555555';

/** An in-memory account: databases, one Worker with secrets, one D1 `settings` row, owner count. */
class FakeWrangler implements WranglerRunner {
  calls: Array<{ args: string[]; stdin?: string }> = [];
  databases: Array<{ name: string; uuid: string }> = [];
  secrets = new Map<string, string>();
  deployed = 0;
  owners = 0;
  credentials = 0;
  noTable = false;
  setting: string | undefined;
  signedIn = true;
  secretListError: string | undefined;
  deployUrl = 'https://mirakl-bridge.harbor-lane.workers.dev';
  cronLimit = false;

  private ok(stdout = '', stderr = ''): WranglerResult {
    return { code: 0, stdout, stderr };
  }
  private bad(stderr: string): WranglerResult {
    return { code: 1, stdout: '', stderr };
  }

  async run(args: readonly string[], options: { stdin?: string } = {}): Promise<WranglerResult> {
    this.calls.push({ args: [...args], ...(options.stdin === undefined ? {} : { stdin: options.stdin }) });
    const [a, b] = args;
    if (a === 'whoami')
      return this.signedIn ? this.ok('You are logged in') : this.ok('You are not authenticated');
    if (a === 'd1' && b === 'list') return this.ok(JSON.stringify(this.databases));
    if (a === 'd1' && b === 'create') {
      this.databases.push({ name: args[2] as string, uuid: DB_ID });
      return this.ok('created');
    }
    if (a === 'deploy') {
      if (this.cronLimit)
        return this.bad(
          'Cron schedules:\n  - This account has reached the Workers Free limit of 5 cron triggers per account. [code: 10072]\nTo learn more about this error, visit: https://developers.cloudflare.com/workers/platform/limits/\nSuccessful trigger changes were not rolled back.',
        );
      this.deployed++;
      return this.ok('Uploaded', `Deployed mirakl-bridge triggers\n  ${this.deployUrl}\n`);
    }
    if (a === 'secret' && b === 'list') {
      if (this.secretListError !== undefined) return this.bad(this.secretListError);
      return this.ok(JSON.stringify([...this.secrets.keys()].map((name) => ({ name, type: 'secret_text' }))));
    }
    if (a === 'secret' && b === 'put') {
      this.secrets.set(args[2] as string, options.stdin ?? '');
      return this.ok();
    }
    if (a === 'd1' && b === 'execute') {
      const sql = args[args.indexOf('--command') + 1] as string;
      if (sql.includes('FROM credentials')) {
        if (this.noTable) return this.bad('D1_ERROR: no such table: credentials: SQLITE_ERROR');
        return this.ok(JSON.stringify([{ results: [{ n: this.credentials }], success: true }]));
      }
      if (sql.startsWith('SELECT COUNT'))
        return this.ok(JSON.stringify([{ results: [{ n: this.owners }], success: true }]));
      if (sql.startsWith('INSERT INTO settings')) {
        this.setting = /'(\{.*\})'/.exec(sql)?.[1];
        return this.ok(JSON.stringify([{ results: [], success: true }]));
      }
    }
    return this.bad(`unexpected: ${args.join(' ')}`);
  }
  count(a: string, b?: string): number {
    return this.calls.filter((c) => c.args[0] === a && (b === undefined || c.args[1] === b)).length;
  }
}

let dir: string;
let fw: FakeWrangler;
let lines: string[];
let base: string;

function opts(extra: Partial<SetupOptions> = {}): SetupOptions {
  return {
    configPath: join(dir, 'wrangler.deploy.jsonc'),
    keyFile: join(dir, 'key.env'),
    baseConfigPath: base,
    ...extra,
  };
}
function deps(extra: Partial<SetupDeps> = {}): SetupDeps {
  return {
    wrangler: fw,
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    fetch: async () => ({ status: 200, text: async () => 'ok' }),
    sleep: async () => {},
    now: () => 1_800_000_000_000,
    platform: process.platform,
    ...extra,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cf-setup-'));
  fw = new FakeWrangler();
  lines = [];
  base = join(dir, 'base.jsonc');
  writeFileSync(
    base,
    `// comment\n{ "name": "mirakl-bridge", "main": "src/index.ts", "compatibility_date": "2026-12-01", /* c */ "observability": { "enabled": true }, "vars": { "MB_PUBLIC_URL": "http://127.0.0.1:8787" } }`,
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const config = () => JSON.parse(readFileSync(join(dir, 'wrangler.deploy.jsonc'), 'utf8'));
const keyFile = () => readFileSync(join(dir, 'key.env'), 'utf8');

describe('the cf:setup command', () => {
  it('builds the packages before setup runs, and stops when the build fails', () => {
    // The Worker is bundled from packages/*/dist: without a build, setup deploys whatever was built last.
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    expect(pkg.scripts['cf:setup']).toMatch(
      /^pnpm -r --filter "\.\/packages\/\*" run build && node scripts\/cf-setup\.ts$/,
    );
  });
});

describe('cf:setup first run', () => {
  it('creates the database, config, key, secret, deploy and a one-time link', async () => {
    const r = await runSetup(opts(), deps());
    expect(r).toMatchObject({ createdDatabase: true, createdKey: true, storedKey: true, ownerLink: true });
    expect(fw.databases).toHaveLength(1);
    const c = config();
    expect(c.d1_databases).toEqual([{ binding: 'DB', database_name: 'mirakl-bridge', database_id: DB_ID }]);
    expect(c.vars.MB_PUBLIC_URL).toBe('https://mirakl-bridge.harbor-lane.workers.dev');
    expect(c.triggers.crons).toEqual([SCHEDULE_CRON]);
    expect(c.workers_dev).toBe(true);
    expect(c.placement).toEqual({ mode: 'smart' });
    expect(c.durable_objects).toBeUndefined();
    expect(fw.deployed).toBe(2); // the first reports the address, the second carries it
    expect(fw.secrets.get('MB_MASTER_KEY')).toMatch(/^v1:[A-Za-z0-9_-]{43}$/);
  });

  it('stores the master key through stdin, never in an argument, and never prints it', async () => {
    await runSetup(opts(), deps());
    const key = fw.secrets.get('MB_MASTER_KEY') as string;
    const put = fw.calls.find((c) => c.args[0] === 'secret' && c.args[1] === 'put');
    expect(put?.stdin).toBe(key);
    expect(JSON.stringify(fw.calls.map((c) => c.args))).not.toContain(key);
    expect(lines.join('\n')).not.toContain(key);
    expect(lines.join('\n')).not.toContain(key.slice(3));
  });

  it('saves the key to a file readable by its owner only, and says to move it', async () => {
    await runSetup(opts(), deps());
    expect(keyFile()).toBe(`MB_MASTER_KEY=${fw.secrets.get('MB_MASTER_KEY')}\n`);
    if (process.platform !== 'win32') expect(statSync(join(dir, 'key.env')).mode & 0o777).toBe(0o600);
    expect(lines.join('\n')).toMatch(/PASSWORD MANAGER/);
  });

  it('stores only the hash of the one-time code, which is in the printed link', async () => {
    await runSetup(opts(), deps());
    const link = lines.find((l) => l.includes('/admin/bootstrap#')) as string;
    const code = link.split('#')[1] as string;
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(link.trim().startsWith('https://mirakl-bridge.harbor-lane.workers.dev/admin/bootstrap#')).toBe(
      true,
    );
    const stored = JSON.parse(fw.setting as string);
    expect(stored.hash).toBe(createHash('sha256').update(code).digest('hex'));
    expect(stored.expiresAt).toBe(1_800_000_000_000 + 3_600_000);
    // the code is in no wrangler argument and no stdin
    expect(JSON.stringify(fw.calls)).not.toContain(code);
  });

  it('uses --public-url, writes a custom-domain route, and needs only one deploy', async () => {
    await runSetup(opts({ publicUrl: 'https://mcp.harbor-lane.example/' }), deps());
    const c = config();
    expect(c.vars.MB_PUBLIC_URL).toBe('https://mcp.harbor-lane.example');
    expect(c.routes).toEqual([{ pattern: 'mcp.harbor-lane.example', custom_domain: true }]);
    expect(c.workers_dev).toBe(false);
    expect(fw.deployed).toBe(1);
  });

  it('refuses an address that is not an https origin', async () => {
    for (const bad of ['http://x.example', 'https://x.example/path', 'nonsense'])
      await expect(runSetup(opts({ publicUrl: bad }), deps())).rejects.toThrow(SetupError);
  });

  it('binds the exact limiter with the fixed class, binding and migration tag', async () => {
    await runSetup(opts({ exactLimiter: true }), deps());
    const c = config();
    expect(c.durable_objects).toEqual({ bindings: [{ name: 'LIMITER', class_name: 'CredentialLimiter' }] });
    expect(c.migrations).toEqual([{ tag: 'v1', new_sqlite_classes: ['CredentialLimiter'] }]);
  });
});

describe('cf:setup run again', () => {
  it('is idempotent: no second database, key, secret or link when everything exists', async () => {
    await runSetup(opts(), deps());
    const key = keyFile();
    const configBefore = readFileSync(join(dir, 'wrangler.deploy.jsonc'), 'utf8');
    fw.owners = 1; // the owner used the link
    const puts = fw.count('secret', 'put');
    lines = [];
    const again = await runSetup(opts(), deps());
    expect(again).toMatchObject({
      createdDatabase: false,
      createdKey: false,
      storedKey: false,
      ownerLink: false,
      ownerExists: true,
    });
    expect(fw.databases).toHaveLength(1);
    expect(fw.count('d1', 'create')).toBe(1);
    expect(fw.count('secret', 'put')).toBe(puts);
    expect(keyFile()).toBe(key);
    expect(readFileSync(join(dir, 'wrangler.deploy.jsonc'), 'utf8')).toBe(configBefore);
    expect(lines.join('\n')).not.toContain('/admin/bootstrap#');
  });

  it('keeps a placement the operator set', async () => {
    await runSetup(opts(), deps());
    const path = join(dir, 'wrangler.deploy.jsonc');
    writeFileSync(path, JSON.stringify({ ...config(), placement: { region: 'aws:us-east-1' } }));
    await runSetup(opts(), deps());
    expect(config().placement).toEqual({ region: 'aws:us-east-1' });
  });

  it('keeps the exact limiter binding once set, without the flag', async () => {
    await runSetup(opts({ exactLimiter: true }), deps());
    await runSetup(opts(), deps());
    expect(config().durable_objects.bindings[0].name).toBe('LIMITER');
  });

  it('never replaces a master key the Worker already has, even with no key file', async () => {
    fw.databases.push({ name: 'mirakl-bridge', uuid: DB_ID });
    fw.secrets.set('MB_MASTER_KEY', 'v1:existing');
    const r = await runSetup(opts({ publicUrl: 'https://mcp.harbor-lane.example' }), deps());
    expect(r).toMatchObject({ createdKey: false, storedKey: false });
    expect(fw.secrets.get('MB_MASTER_KEY')).toBe('v1:existing');
    expect(existsSync(join(dir, 'key.env'))).toBe(false);
  });

  it('reuses a key file left by a run that stopped before storing the secret', async () => {
    fw.secrets.clear();
    const original = deps();
    const failing: SetupDeps = {
      ...original,
      wrangler: {
        run: async (args, o) =>
          args[0] === 'secret' && args[1] === 'put'
            ? { code: 1, stdout: '', stderr: 'network down' }
            : fw.run(args, o),
      },
    };
    await expect(runSetup(opts(), failing)).rejects.toThrow(/Storing MB_MASTER_KEY/);
    const saved = keyFile();
    await runSetup(opts(), deps());
    expect(keyFile()).toBe(saved);
    expect(`MB_MASTER_KEY=${fw.secrets.get('MB_MASTER_KEY')}\n`).toBe(saved);
  });

  it('stops without touching the key when it cannot tell whether the Worker has one', async () => {
    fw.databases.push({ name: 'mirakl-bridge', uuid: DB_ID });
    fw.secretListError = 'Authentication error [code: 10000]';
    await expect(runSetup(opts({ publicUrl: 'https://mcp.harbor-lane.example' }), deps())).rejects.toThrow(
      /Listing the Worker secrets/,
    );
    expect(fw.count('secret', 'put')).toBe(0);
    expect(existsSync(join(dir, 'key.env'))).toBe(false);
  });

  it('refuses to generate a key when D1 already holds credentials, and keeps the secret absent', async () => {
    fw.databases.push({ name: 'mirakl-bridge', uuid: DB_ID });
    fw.credentials = 3;
    await expect(runSetup(opts({ publicUrl: 'https://mcp.harbor-lane.example' }), deps())).rejects.toThrow(
      /existing key/,
    );
    expect(fw.count('secret', 'put')).toBe(0);
    expect(existsSync(join(dir, 'key.env'))).toBe(false);
  });

  it('generates a key when the credentials table does not exist yet (a first run)', async () => {
    fw.noTable = true;
    const r = await runSetup(opts(), deps());
    expect(r.createdKey).toBe(true);
  });

  it('refuses a key file inside the repository that git would not ignore', async () => {
    await expect(runSetup(opts({ keyFile: join(process.cwd(), 'oops-key.env') }), deps())).rejects.toThrow(
      /git ignores/,
    );
  });

  it('explains a deploy refused for want of a Cron Trigger', async () => {
    fw.cronLimit = true;
    await expect(runSetup(opts(), deps())).rejects.toThrow(/no Cron Trigger left .*5 per account/);
  });

  it('refuses when wrangler is not signed in', async () => {
    fw.signedIn = false;
    await expect(runSetup(opts(), deps())).rejects.toThrow(/not signed in/);
    expect(fw.count('d1')).toBe(0);
  });

  it('reports a Worker that never answers, after waiting', async () => {
    await expect(
      runSetup(
        opts({ publicUrl: 'https://mcp.harbor-lane.example' }),
        deps({ fetch: async () => ({ status: 503, text: async () => '' }) }),
      ),
    ).rejects.toThrow(/did not answer/);
  });
});

describe('parseJsonc', () => {
  it('reads comments, trailing commas and strings that contain slashes', () => {
    expect(parseJsonc('// c\n{ "a": "http://x", /* b */ "n": [1,], }')).toEqual({ a: 'http://x', n: [1] });
  });
});
