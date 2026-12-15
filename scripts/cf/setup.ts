// SPDX-License-Identifier: Apache-2.0
// `pnpm cf:setup`: everything a first Cloudflare deployment needs, and safe to run again (ADR-0021).
//
//   1. finds the D1 database by name, or creates it (never a second one);
//   2. writes apps/worker/wrangler.deploy.jsonc (git-ignored): database id, MB_PUBLIC_URL, Cron Triggers;
//   3. makes the master key when the Worker has none, keeps it in a git-ignored file (mode 0600) and stores it as the
//      Worker secret MB_MASTER_KEY through standard input (never an argument); never regenerates an existing one;
//   4. deploys, waits for the Worker to migrate its database;
//   5. when there is no owner yet, stores the hash and expiry (1 hour) of a one-time code in D1 and prints the link
//      https://<public url>/admin/bootstrap#<code>. The code is the one secret this program prints, on purpose: it is
//      single-use, short-lived, and only its hash is stored.
// The master key, and any value that is a key or token, is never printed and never passed as an argument.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CRONS } from '../../apps/worker/src/crons.ts';
import type { WranglerRunner } from './wrangler.ts';

const WORKER_DIR = fileURLToPath(new URL('../../apps/worker/', import.meta.url));
export const DEPLOY_CONFIG = resolve(WORKER_DIR, 'wrangler.deploy.jsonc');
export const BASE_CONFIG = resolve(WORKER_DIR, 'wrangler.jsonc');
export const DEFAULT_KEY_FILE = resolve(WORKER_DIR, '.mb-master-key.env');
export const BOOTSTRAP_TTL_MS = 60 * 60 * 1000;
const SETTING_KEY = 'bootstrap.code';

export class SetupError extends Error {
  override readonly name = 'SetupError';
}

export interface SetupOptions {
  /** Worker name; default `mirakl-bridge`. */
  readonly workerName?: string;
  /** D1 database name; default `mirakl-bridge`. */
  readonly database?: string;
  /** The address clients use. Absent: the existing config's, else the workers.dev address the first deploy reports. */
  readonly publicUrl?: string;
  /** Bind the Durable Object of the exact limiter (P3-11): class CredentialLimiter, binding LIMITER, migration v1. */
  readonly exactLimiter?: boolean;
  readonly keyFile?: string;
  readonly configPath?: string;
  readonly baseConfigPath?: string;
  readonly skipOwnerLink?: boolean;
}

export interface SetupDeps {
  readonly wrangler: WranglerRunner;
  /** Prints a line to standard output. Never receives the master key. */
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  /** The platform fetch, for waiting on the Worker; injectable. */
  readonly fetch?: (
    url: string,
    init?: { signal?: AbortSignal },
  ) => Promise<{ status: number; text(): Promise<string> }>;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly platform?: string;
  /** Random bytes; defaults to the platform CSPRNG. Tests inject. */
  readonly randomBytes?: (n: number) => Uint8Array;
}

const b64url = (b: Uint8Array): string => Buffer.from(b).toString('base64url');

/** JSON with // and /* *​/ comments, as wrangler.jsonc is written. Strings are left alone. */
export function parseJsonc(text: string): Record<string, unknown> {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      i = i < 0 ? text.length : i + 2;
    } else {
      out += c;
      i++;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1')) as Record<string, unknown>;
}

function readJsonc(path: string): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return parseJsonc(readFileSync(path, 'utf8'));
  } catch {
    throw new SetupError(`${path} is not valid JSON. Fix it or delete it: setup writes it again.`);
  }
}

/** The text of an error a user can act on: wrangler's own stderr, which names no secret of ours. */
function failure(what: string, r: { stderr: string; stdout: string }): SetupError {
  const detail = (r.stderr.trim() || r.stdout.trim()).split('\n').slice(-6).join('\n');
  return new SetupError(`${what} failed.${detail === '' ? '' : `\n${detail}`}`);
}

function jsonOf<T>(text: string): T | undefined {
  const start = Math.min(...['[', '{'].map((c) => text.indexOf(c)).filter((n) => n >= 0));
  if (!Number.isFinite(start)) return undefined;
  try {
    return JSON.parse(text.slice(start)) as T;
  } catch {
    return undefined;
  }
}

interface ConfigInput {
  readonly base: Record<string, unknown>;
  readonly existing: Record<string, unknown> | undefined;
  readonly name: string;
  readonly database: string;
  readonly databaseId: string;
  readonly publicUrl: string | undefined;
  readonly exactLimiter: boolean;
}

/** The deploy configuration: the existing one (so a user's own additions survive) or the base, with our fields set. */
export function buildConfig(i: ConfigInput): Record<string, unknown> {
  const config: Record<string, unknown> = { ...(i.existing ?? i.base) };
  delete config['$schema'];
  config['name'] = i.name;
  config['d1_databases'] = [{ binding: 'DB', database_name: i.database, database_id: i.databaseId }];
  config['triggers'] = { crons: [...CRONS] };
  // Smart Placement runs the Worker near D1 and the marketplace instead of near the caller: a call makes several D1
  // round trips and upstream requests, so that saves more than the caller's single round trip costs. A placement the
  // operator set is kept.
  if (config['placement'] === undefined) config['placement'] = { mode: 'smart' };
  const vars = { ...((config['vars'] as Record<string, unknown> | undefined) ?? {}) };
  if (i.publicUrl === undefined) delete vars['MB_PUBLIC_URL'];
  else vars['MB_PUBLIC_URL'] = i.publicUrl;
  config['vars'] = vars;
  if (i.publicUrl !== undefined) {
    const host = new URL(i.publicUrl).hostname;
    if (host.endsWith('.workers.dev')) {
      config['workers_dev'] = true;
      delete config['routes'];
    } else {
      config['workers_dev'] = false;
      config['routes'] = [{ pattern: host, custom_domain: true }];
    }
  }
  if (i.exactLimiter) {
    config['durable_objects'] = { bindings: [{ name: 'LIMITER', class_name: 'CredentialLimiter' }] };
    config['migrations'] = [{ tag: 'v1', new_sqlite_classes: ['CredentialLimiter'] }];
  }
  return config;
}

const hasLimiter = (c: Record<string, unknown> | undefined): boolean =>
  JSON.stringify(c?.['durable_objects'] ?? '').includes('"LIMITER"');

/** Writes a new file readable by its owner only; never replaces an existing one. */
function writePrivateFile(path: string, content: string, platform: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { mode: 0o600, flag: 'wx' });
  if (platform !== 'win32') chmodSync(path, 0o600);
}

const REPO_ROOT = resolve(WORKER_DIR, '../..');

function isInRepo(path: string): boolean {
  const full = resolve(path);
  return full === REPO_ROOT || full.startsWith(`${REPO_ROOT}${sep}`);
}

/** A key file inside the repository must match the git-ignored pattern `.mb-master-key*`; anywhere else is fine. */
export function assertIgnoredKeyFile(path: string): void {
  const full = resolve(path);
  const base = full.slice(full.lastIndexOf(sep) + 1);
  if (isInRepo(full) && !base.startsWith('.mb-master-key'))
    throw new SetupError(
      'A key file inside the repository must be named .mb-master-key* so git ignores it (or put it outside the repository). Refusing to risk committing the master key.',
    );
}

const MASTER_KEY_RE = /^v[1-9]\d{0,6}:[A-Za-z0-9_-]{43}$/;

function keyFromFile(path: string): string | undefined {
  if (!existsSync(path)) return undefined;
  const line = readFileSync(path, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith('MB_MASTER_KEY='));
  const value = line?.slice('MB_MASTER_KEY='.length);
  if (value === undefined || !MASTER_KEY_RE.test(value))
    throw new SetupError(
      `${path} exists but does not hold an MB_MASTER_KEY=v1:... line. Move it away (keep a copy if it matters) and run setup again.`,
    );
  return value;
}

export interface SetupResult {
  readonly databaseId: string;
  readonly publicUrl: string;
  readonly createdDatabase: boolean;
  readonly createdKey: boolean;
  readonly storedKey: boolean;
  readonly ownerLink: boolean;
  readonly ownerExists: boolean;
}

export async function runSetup(options: SetupOptions, deps: SetupDeps): Promise<SetupResult> {
  const { wrangler, out } = deps;
  const platform = deps.platform ?? process.platform;
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const rand = deps.randomBytes ?? ((n: number) => new Uint8Array(randomBytes(n)));
  const name = options.workerName ?? 'mirakl-bridge';
  const database = options.database ?? 'mirakl-bridge';
  const configPath = options.configPath ?? DEPLOY_CONFIG;
  const keyFile = options.keyFile ?? DEFAULT_KEY_FILE;
  assertIgnoredKeyFile(keyFile);
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name))
    throw new SetupError('The Worker name must be lower-case letters, digits and "-".');
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/.test(database))
    throw new SetupError('The database name must be letters, digits, "-" and "_".');
  const base = readJsonc(options.baseConfigPath ?? BASE_CONFIG);
  if (base === undefined) throw new SetupError('apps/worker/wrangler.jsonc is missing.');
  const configArgs = ['--config', configPath];

  const who = await wrangler.run(['whoami']);
  if (who.code !== 0 || /not authenticated/i.test(who.stdout + who.stderr))
    throw new SetupError(
      'wrangler is not signed in to Cloudflare. Run `pnpm --filter @mirakl-bridge/worker exec wrangler login` and try again.',
    );

  // 1. the database
  const listDatabases = async (): Promise<Array<{ name: string; uuid: string }>> => {
    const r = await wrangler.run(['d1', 'list', '--json']);
    if (r.code !== 0) throw failure('Listing D1 databases', r);
    const parsed = jsonOf<Array<{ name: string; uuid: string }>>(r.stdout);
    if (!Array.isArray(parsed)) throw new SetupError('wrangler did not answer `d1 list --json` with JSON.');
    return parsed;
  };
  let databaseId = (await listDatabases()).find((d) => d.name === database)?.uuid;
  let createdDatabase = false;
  if (databaseId === undefined) {
    out(`Creating the D1 database "${database}".`);
    const created = await wrangler.run(['d1', 'create', database]);
    if (created.code !== 0) throw failure('Creating the D1 database', created);
    databaseId = (await listDatabases()).find((d) => d.name === database)?.uuid;
    if (databaseId === undefined)
      throw new SetupError('The database was created but wrangler does not list it. Run setup again.');
    createdDatabase = true;
  } else out(`D1 database "${database}" already exists; using it.`);

  // 2. the configuration, and (without an address) the first deploy that reports the workers.dev one
  const existing = readJsonc(configPath);
  const existingUrl =
    ((existing?.['vars'] as Record<string, unknown> | undefined)?.['MB_PUBLIC_URL'] as string | undefined) ??
    undefined;
  let publicUrl = options.publicUrl?.trim().replace(/\/+$/, '') ?? existingUrl;
  if (publicUrl !== undefined) {
    let u: URL;
    try {
      u = new URL(publicUrl);
    } catch {
      throw new SetupError(
        '--public-url must be an absolute https URL such as https://mirakl-bridge.example.com.',
      );
    }
    if (
      u.protocol !== 'https:' ||
      u.pathname !== '/' ||
      u.search !== '' ||
      u.hash !== '' ||
      u.username !== ''
    )
      throw new SetupError('--public-url must be an https origin without a path, query or credentials.');
    publicUrl = u.origin;
  }
  const exactLimiter = options.exactLimiter === true || hasLimiter(existing);
  const write = (url: string | undefined): void => {
    const config = buildConfig({
      base,
      existing,
      name,
      database,
      databaseId: databaseId as string,
      publicUrl: url,
      exactLimiter,
    });
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  };
  write(publicUrl);

  const deploy = async (): Promise<string> => {
    const r = await wrangler.run(['deploy', ...configArgs]);
    if (r.code !== 0) {
      // Wrangler puts the reason above its last lines; this one is common on the Free plan and has a clear remedy.
      if (/code: 10072\]|cron triggers per account/i.test(`${r.stdout}\n${r.stderr}`))
        throw new SetupError(
          'Deploying the Worker failed: the account has no Cron Trigger left (the Workers Free plan allows 5 per account, and this Worker needs 1 for its purge and key rotation). Remove a Cron Trigger from another Worker, or move the account to Workers Paid, and run setup again.',
        );
      throw failure('Deploying the Worker', r);
    }
    return `${r.stdout}\n${r.stderr}`;
  };

  // 3. the Worker must exist before secrets can be listed or stored: deploy first
  out('Deploying the Worker.');
  const firstOutput = await deploy();
  if (publicUrl === undefined) {
    const found = /https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.workers\.dev/i.exec(firstOutput)?.[0];
    if (found === undefined)
      throw new SetupError(
        'The deploy did not report the Worker address. Run setup again with --public-url https://<your address>.',
      );
    publicUrl = found;
    out(`Public address: ${publicUrl}`);
    write(publicUrl);
    await deploy();
  }

  const d1 = async (sql: string): Promise<unknown> => {
    const r = await wrangler.run([
      'd1',
      'execute',
      database,
      '--remote',
      '--json',
      ...configArgs,
      '--command',
      sql,
    ]);
    if (r.code !== 0) throw failure('Running a D1 command', r);
    return jsonOf(r.stdout);
  };
  // 4. the master key
  const secrets = await wrangler.run(['secret', 'list', '--format', 'json', ...configArgs]);
  if (secrets.code !== 0) throw failure('Listing the Worker secrets', secrets);
  const names = jsonOf<Array<{ name: string }>>(secrets.stdout);
  if (!Array.isArray(names))
    throw new SetupError('wrangler did not answer `secret list` with JSON; not touching the master key.');
  let createdKey = false;
  let storedKey = false;
  if (names.some((s) => s.name === 'MB_MASTER_KEY')) {
    out('The Worker already has MB_MASTER_KEY; leaving it alone.');
  } else {
    let key = keyFromFile(keyFile);
    if (key === undefined) {
      // A new key would make every sealed credential already in D1 unreadable (a second machine, or a deleted secret).
      const probe = await wrangler.run([
        'd1',
        'execute',
        database,
        '--remote',
        '--json',
        ...configArgs,
        '--command',
        'SELECT COUNT(*) AS n FROM credentials',
      ]);
      if (probe.code !== 0) {
        if (!/no such table/i.test(`${probe.stdout}\n${probe.stderr}`))
          throw failure('Checking the database for stored credentials', probe);
      } else {
        const rows = jsonOf<Array<{ results?: Array<{ n?: number }> }>>(probe.stdout);
        if (Number(rows?.[0]?.results?.[0]?.n ?? 0) > 0)
          throw new SetupError(
            `The Worker has no MB_MASTER_KEY, but the database already holds stored credentials. A new key would make them unreadable, so setup stops. Supply the existing key: save it as MB_MASTER_KEY=v1:... in ${keyFile} (or pass --key-file with the file that holds it) and run setup again.`,
          );
      }
      key = `v1:${b64url(rand(32))}`;
      writePrivateFile(keyFile, `MB_MASTER_KEY=${key}\n`, platform);
      createdKey = true;
      out(`The master key was written to ${keyFile} (readable by you only).`);
      out(
        'MOVE IT INTO A PASSWORD MANAGER NOW and keep a copy outside this machine. Without it the stored Mirakl',
      );
      out(
        isInRepo(keyFile)
          ? 'secrets cannot be recovered. It is never printed and is not committed (the file is git-ignored).'
          : 'secrets cannot be recovered. It is never printed.',
      );
      if (platform === 'win32')
        out('On Windows the file mode is not enforced: restrict the file to your account yourself.');
    } else
      out(`Using the master key already saved in ${keyFile} (an earlier run stopped before storing it).`);
    const put = await wrangler.run(['secret', 'put', 'MB_MASTER_KEY', ...configArgs], { stdin: key });
    if (put.code !== 0) throw failure('Storing MB_MASTER_KEY', put);
    storedKey = true;
    out('Stored MB_MASTER_KEY as a Worker secret.');
  }

  // 5. wait for the Worker to boot (it migrates its database on the first request)
  const doFetch = deps.fetch ?? ((url, init) => fetch(url, init));
  let healthy = false;
  for (let attempt = 0; attempt < 20 && !healthy; attempt++) {
    try {
      const res = await doFetch(`${publicUrl}/healthz`, { signal: AbortSignal.timeout(10_000) });
      healthy = res.status === 200 && (await res.text()).trim() === 'ok';
    } catch {
      healthy = false;
    }
    if (!healthy) await sleep(3000);
  }
  if (!healthy)
    throw new SetupError(
      `The Worker did not answer at ${publicUrl}/healthz. It may still be propagating (try setup again in a minute), or the address is wrong: check --public-url and the Worker logs (wrangler tail).`,
    );

  // 6. the first owner
  let ownerLink = false;
  let ownerExists = false;
  if (options.skipOwnerLink !== true) {
    const rows = (await d1("SELECT COUNT(*) AS n FROM users WHERE role = 'owner'")) as
      | Array<{ results?: Array<{ n?: number }> }>
      | undefined;
    ownerExists = Number(rows?.[0]?.results?.[0]?.n ?? 0) > 0;
    if (ownerExists)
      out('An owner already exists; no setup link made. Use your admin token (see the guide).');
    else {
      const code = b64url(rand(32));
      const hash = createHash('sha256').update(code).digest('hex');
      const expiresAt = now() + BOOTSTRAP_TTL_MS;
      // Only the hash goes to D1 (and into the command line); the code stays in this process and the printed link.
      await d1(
        `INSERT INTO settings (key, value) VALUES ('${SETTING_KEY}', '{"hash":"${hash}","expiresAt":${expiresAt}}') ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      );
      ownerLink = true;
      out('');
      out('Open this link to create the first owner (it works once and expires in 1 hour):');
      out(`  ${publicUrl}/admin/bootstrap#${code}`);
      out(
        'The link carries a one-time code. Do not paste it anywhere shared. Running setup again makes a new link and cancels this one.',
      );
    }
  }

  out('');
  out('Next steps:');
  out(
    `  1. ${ownerLink ? 'Open the link above and copy the admin token it shows once.' : 'Have your admin token ready (MB_ADMIN_TOKEN).'}`,
  );
  out(`  2. export MB_ADMIN_URL=${publicUrl}   and   MB_ADMIN_TOKEN=<the token>`);
  out(
    '  3. Add an instance, a credential and a workspace with `mirakl-bridge admin ...` (docs/guide/cloudflare.md).',
  );
  return { databaseId, publicUrl, createdDatabase, createdKey, storedKey, ownerLink, ownerExists };
}
