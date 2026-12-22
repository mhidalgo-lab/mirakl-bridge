// SPDX-License-Identifier: Apache-2.0
// `mirakl-bridge admin <resource> <verb>`: manage a team server, either its local database or a remote server.
// stdout carries the command's result only (a table, or JSON with --json); progress and prompts go to stderr.
import { generateMasterKey, hashToken, KeyError, rotateCredentials } from '@mirakl-bridge/auth';
import { outboundFetch } from '@mirakl-bridge/core';
import { bootstrapOwner } from '@mirakl-bridge/http-app';
import { ConfigError, type Env } from '../config.ts';
import { adminLogger, loadKeys, openRuntime } from '../serve/boot.ts';
import { parseServeEnv } from '../serve/env.ts';
import { type FlagSpec, parseFlags, rejectSecretFlags, UsageError } from './args.ts';
import { COMMANDS, type Ctx, parseCommand } from './commands.ts';
import { configCommand } from './config-transfer.ts';
import { exportCommand, importSqlCommand } from './migrate.ts';
import { readSecret, type TtyLike } from './secret.ts';
import { ApiFailure, chooseTarget, openTransport, remoteOrigin } from './transport.ts';

export interface AdminIo {
  readonly env: Env;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly stdin?: TtyLike | undefined;
}

export const ADMIN_USAGE = `Usage: mirakl-bridge admin <resource> <verb> [options]

Targets: the local database (MB_DATABASE + MB_MASTER_KEY; default) or a remote server (MB_ADMIN_URL + MB_ADMIN_TOKEN,
or --remote). --json prints the API's JSON. Secrets are read from standard input (--secret-stdin) or from a named
environment variable (--secret-env NAME), never from the command line.
Device tokens: \`token create --user\` for another person needs an owner's admin token, and nobody makes a device token for
another person on a personal workspace; admins create their own only.

Setup (local only):
  admin init --name NAME --email EMAIL [--token-only]   Create the first owner and print their admin token once
  admin setup-code [--ttl-minutes N]                    Print a one-time code (valid 60 minutes by default) that makes the first owner
                                                        at /auth/setup after they sign in with an identity provider
  admin init --remote --name NAME --email EMAIL         Same on a Worker, with the one-time setup code read from standard input
                                                        (MB_ADMIN_URL names the server; no admin token yet)
  export --out FILE [--skip-audit] [--force]            Export this database (MB_DATABASE) for a move to a Worker (docs/guide/cloudflare.md)
  import-sql --in FILE --out FILE [--target-key-file F] Re-wrap an export's secrets under the Worker's key (MB_TARGET_MASTER_KEY)
                                                        and write the SQL for "wrangler d1 execute --file"
  config export --out FILE [--include-secrets (--passphrase-stdin | --passphrase-env NAME)] [--force]
                                                        Write instances, credentials, workspaces and grants to a file
  config import --in FILE [--apply] [--update] [--allow-switches] [--allow-wider-access]
                [--passphrase-stdin | --passphrase-env NAME]
                                                        Merge such a file into this database (a dry run without --apply)
  key generate [--version N]                            Print a new MB_MASTER_KEY value
  key rotate                                            Re-wrap stored secrets under MB_MASTER_KEY (old keys in MB_MASTER_KEY_PREVIOUS)

Commands:
${Object.values(COMMANDS)
  .map((c) => `  admin ${c.usage}`)
  .join('\n')}`;

const SETUP_CODE_FLAGS: FlagSpec = { 'ttl-minutes': 'string' };

/**
 * The one-time code of the first owner through sign-in (ADR-0022). Local only: the code is made here, only its hash is
 * stored, and it is printed once on stdout (nothing else on stdout, so `code=$(mirakl-bridge admin setup-code)` works).
 * Instructions go to stderr. Refused when an owner exists. Never read from or written to a command-line argument.
 */
async function setupCode(io: AdminIo, args: readonly string[]): Promise<number> {
  const { flags, positionals } = parseFlags(args, SETUP_CODE_FLAGS);
  if (positionals.length > 0) throw new UsageError('admin setup-code takes options only.');
  const minutes = flags['ttlMinutes'] === undefined ? 60 : Number(flags['ttlMinutes']);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)
    throw new UsageError('--ttl-minutes must be a whole number from 1 to 1440.');
  const config = parseServeEnv(io.env, { mode: 'admin' });
  if (config.masterKey === undefined)
    throw new ConfigError(
      'MB_MASTER_KEY is not set. Generate one with `mirakl-bridge admin key generate` and keep it safe.',
    );
  const runtime = await openRuntime(config, { verify: false, logger: adminLogger(config, io.env) });
  try {
    const { storage, deps } = runtime;
    if ((await storage.users.count('owner')) > 0) {
      io.err(
        'This database is already set up: an owner exists, so there is no setup code to make. Sign in at /auth/sign-in, or use `admin token create --kind admin` for a token.',
      );
      return 1;
    }
    const bytes = deps.random.bytes(32);
    const code = btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    await storage.bootstrap.issue(await hashToken(code), deps.clock.now() + minutes * 60_000);
    io.out(code);
    io.err(
      `Setup code made (valid ${minutes} minutes, shown once). Open ${config.app.publicUrl}/auth/sign-in, sign in with the account that should own this server, then paste the code when asked.`,
    );
    return 0;
  } finally {
    await runtime.close();
  }
}

const INIT_FLAGS: FlagSpec = { name: 'string', email: 'string', 'token-only': 'boolean' };

async function init(io: AdminIo, args: readonly string[]): Promise<number> {
  const { flags, positionals } = parseFlags(args, INIT_FLAGS);
  if (positionals.length > 0) throw new UsageError('admin init takes options only.');
  const name = flags['name'];
  const email = flags['email'];
  if (typeof name !== 'string' || typeof email !== 'string')
    throw new UsageError('admin init needs --name NAME and --email EMAIL (the first owner).');
  if (flags['remote'] === true) return initRemote(io, flags, name, email);
  const config = parseServeEnv(io.env, { mode: 'admin' });
  if (config.masterKey === undefined)
    throw new ConfigError(
      'MB_MASTER_KEY is not set. Generate one with `mirakl-bridge admin key generate` and keep it safe.',
    );
  const runtime = await openRuntime(config, { verify: false, logger: adminLogger(config, io.env) });
  try {
    const { storage, deps } = runtime;
    if ((await storage.users.count('owner')) > 0) {
      let after: string | undefined;
      const owners: string[] = [];
      do {
        const page = await storage.users.list({ limit: 100, ...(after === undefined ? {} : { after }) });
        for (const u of page.items) {
          if (u.role !== 'owner') continue;
          const tokens = await storage.tokens.list({ userId: u.id, kind: 'admin', limit: 1 });
          if (tokens.items.length === 0) owners.push(u.email);
        }
        after = page.next;
      } while (after !== undefined);
      if (owners.length > 0) {
        io.err(
          `An owner (${owners[0]}) exists but has no admin token: a previous \`admin init\` stopped between its two writes. Create one with:\n  mirakl-bridge admin token create --kind admin --user ${owners[0]} --name recovery`,
        );
      } else {
        io.err(
          'This database is already set up: an owner exists. `admin init` runs once. Use `admin token create --kind admin` to make another admin token.',
        );
      }
      return 1;
    }
    let result: Awaited<ReturnType<typeof bootstrapOwner>>;
    try {
      result = await bootstrapOwner(storage, { name, email }, deps.clock.now(), deps.random);
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : 'The owner could not be created.');
    }
    const record = { ...result.tokenRecord } as Record<string, unknown>;
    delete record['hash'];
    if (flags['tokenOnly'] === true) io.out(result.token);
    else if (flags['json'] === true)
      io.out(JSON.stringify({ user: result.user, token: result.token, tokenRecord: record }, null, 2));
    else
      io.out(
        `Created owner ${result.user.email} (${result.user.id}).\nAdmin token (valid 30 days, shown once, copy it now): ${result.token}\nFrom here on, local commands need no token; to manage this server remotely set MB_ADMIN_URL and MB_ADMIN_TOKEN.`,
      );
    return 0;
  } finally {
    await runtime.close();
  }
}

/**
 * The first owner of a Worker: the one-time code `pnpm cf:setup` made (the part after `#` of its link) is read from
 * standard input, never from an argument, and sent to the server's bootstrap endpoint. For machines without a browser.
 */
async function initRemote(
  io: AdminIo,
  flags: Record<string, unknown>,
  name: string,
  email: string,
): Promise<number> {
  const url = io.env['MB_ADMIN_URL'];
  if (url === undefined || url.trim() === '')
    throw new ConfigError(
      'MB_ADMIN_URL is not set. Set it to the address of the server, for example https://mirakl-bridge.example.com.',
    );
  const origin = remoteOrigin(url.trim());
  const code = await readSecret({ stdin: true }, io.env, io.stdin, (t) => io.err(t.replace(/\n$/, '')));
  let res: Response;
  try {
    res = await outboundFetch(`${origin}/admin/api/v1/bootstrap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ code, name, email }),
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new ConfigError('The server could not be reached (MB_ADMIN_URL).');
  }
  const raw = await res.text();
  let json: {
    error?: { message?: string; hint?: string };
    token?: string;
    user?: { email: string; id: string };
  } = {};
  try {
    json = JSON.parse(raw) as typeof json;
  } catch {
    throw new ConfigError('The server did not answer with JSON. Is MB_ADMIN_URL a mirakl-bridge server?');
  }
  const plain = (t: string): string => printable(t);
  if (
    res.status !== 201 ||
    typeof json.token !== 'string' ||
    !/^mba_[A-Za-z0-9_-]{43}$/.test(json.token) ||
    json.user === undefined
  ) {
    // Server-supplied text is printed without control characters (it could carry terminal escape sequences).
    io.err(
      `Error: ${plain(json.error?.message ?? `The server answered ${res.status}.`)}${json.error?.hint === undefined ? '' : `\n${plain(json.error.hint)}`}`,
    );
    return 1;
  }
  if (flags['tokenOnly'] === true) io.out(json.token);
  else if (flags['json'] === true) io.out(JSON.stringify({ user: json.user, token: json.token }, null, 2));
  else
    io.out(
      `Created owner ${plain(String(json.user.email))} (${plain(String(json.user.id))}).\nAdmin token (valid 30 days, shown once, copy it now): ${json.token}\nUse it with MB_ADMIN_URL=${origin} and MB_ADMIN_TOKEN to manage this server.`,
    );
  return 0;
}

function keyGenerate(io: AdminIo, args: readonly string[]): number {
  const { flags, positionals } = parseFlags(args, { version: 'number' });
  if (positionals.length > 0) throw new UsageError('key generate takes --version N only.');
  const version = (flags['version'] as number | undefined) ?? 1;
  try {
    const key = generateMasterKey(version);
    if (flags['json'] === true) io.out(JSON.stringify({ version, key }, null, 2));
    else io.out(key);
    io.err(
      `New master key v${version}. Keep it outside the database and out of version control. To rotate to it, set MB_MASTER_KEY to this value and move the old one into MB_MASTER_KEY_PREVIOUS, then run \`mirakl-bridge admin key rotate\`.`,
    );
    return 0;
  } catch (error) {
    if (error instanceof KeyError) throw new UsageError(error.message);
    throw error;
  }
}

async function keyRotate(io: AdminIo, args: readonly string[]): Promise<number> {
  const { flags, positionals } = parseFlags(args, {});
  if (positionals.length > 0) throw new UsageError('key rotate takes no arguments.');
  if (flags['remote'] === true) throw new UsageError('key rotate works on the local database only.');
  const config = parseServeEnv(io.env, { mode: 'admin' });
  const keyring = await loadKeys(config);
  const runtime = await openRuntime(config, { verify: false, logger: adminLogger(config, io.env) });
  const abort = new AbortController();
  const onSignal = (): void => abort.abort();
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    io.err(
      `Re-wrapping stored secrets under master key v${keyring.current.version} (keys known: ${keyring
        .versions()
        .map((v) => `v${v}`)
        .join(', ')}).`,
    );
    let result: Awaited<ReturnType<typeof rotateCredentials>>;
    try {
      result = await rotateCredentials(runtime.storage, keyring, {
        signal: abort.signal,
        onProgress: ({ done }) => {
          if (done % 10 === 0) io.err(`  re-wrapped ${done}`);
        },
      });
    } catch (error) {
      if (error instanceof KeyError)
        throw new ConfigError(
          `${error.message} ${error.hint} Nothing is lost: run the command again once the key is in place; it resumes where it stopped.`,
        );
      throw error;
    }
    const firstFailure = result.failed[0];
    if (firstFailure !== undefined)
      throw new ConfigError(
        `${result.failed.length} secret(s) could not be re-wrapped (${result.failed
          .slice(0, 5)
          .map((f) => f.id)
          .join(
            ', ',
          )}${result.failed.length > 5 ? ', …' : ''}). ${firstFailure.message} ${firstFailure.hint} Nothing is lost: run the command again once the key is in place; it resumes where it stopped.`,
      );
    const now = runtime.deps.clock.now();
    await runtime.storage.audit.append({
      at: now,
      kind: 'admin',
      action: 'key.rotate',
      outcome: abort.signal.aborted ? 'error' : 'ok',
    });
    if (abort.signal.aborted) {
      io.err(`Interrupted after ${result.rewrapped} secret(s). Run the command again to continue.`);
      return 130;
    }
    if (flags['json'] === true)
      io.out(JSON.stringify({ rewrapped: result.rewrapped, version: keyring.current.version }, null, 2));
    else io.out(`Re-wrapped ${result.rewrapped} secret(s) under master key v${keyring.current.version}.`);
    io.err(
      'Done. The server no longer needs the older keys for these secrets: once every deployment of this database runs with the new key, remove them from MB_MASTER_KEY_PREVIOUS.',
    );
    return 0;
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    await runtime.close();
  }
}

/** Server-supplied text without control characters (it could carry terminal escape sequences), at most 500 long. */
function printable(text: string): string {
  let out = '';
  for (const ch of text.slice(0, 500)) {
    const c = ch.codePointAt(0) as number;
    out += c < 0x20 || (c >= 0x7f && c <= 0x9f) ? ' ' : ch;
  }
  return out;
}

/** Names what is known; what the user typed is never echoed (it may be a secret typed in the wrong place). */
function unknownCommand(first: string | undefined, second: string | undefined): string {
  const resources = [...new Set(Object.keys(COMMANDS).map((n) => n.split(' ')[0]))];
  const known = (name: string | undefined): boolean => name !== undefined && resources.includes(name);
  if (!known(first))
    return `Unknown resource. Resources: ${[...new Set([...resources, 'init', 'setup-code', 'key', 'config', 'export', 'import-sql'])].join(', ')}.`;
  const verbs = Object.keys(COMMANDS)
    .filter((n) => n.startsWith(`${first} `))
    .map((n) => n.split(' ')[1]);
  return `Unknown verb for "${first}"${second === undefined ? ' (missing)' : ''}. Verbs: ${verbs.join(', ')}.`;
}

export async function runAdmin(args: readonly string[], io: AdminIo): Promise<number> {
  try {
    rejectSecretFlags(args);
    const [first, second] = args;
    if (first === undefined || first === 'help' || first === '--help' || first === '-h') {
      io.out(ADMIN_USAGE);
      return 0;
    }
    if (first === 'init') return await init(io, args.slice(1));
    if (first === 'setup-code') return await setupCode(io, args.slice(1));
    if (first === 'key' && second === 'generate') return keyGenerate(io, args.slice(2));
    if (first === 'key' && second === 'rotate') return await keyRotate(io, args.slice(2));
    if (first === 'config') return await configCommand(io, args.slice(1));
    if (first === 'export') return await exportCommand(io, args.slice(1));
    if (first === 'import-sql') return await importSqlCommand(io, args.slice(1));
    const found = parseCommand(args);
    if (found === undefined)
      throw new UsageError(`${unknownCommand(first, second)} Run \`mirakl-bridge admin help\`.`);
    const { command, parsed } = found;
    if (parsed.flags['help'] === true) {
      io.out(`mirakl-bridge admin ${command.usage}`);
      return 0;
    }
    const target = chooseTarget(parsed.flags as { remote?: boolean; local?: boolean }, io.env);
    const transport = await openTransport(target, io.env);
    try {
      const ctx: Ctx = {
        t: transport,
        json: parsed.flags['json'] === true,
        env: io.env,
        stdin: io.stdin,
        out: io.out,
        err: io.err,
      };
      await command.run(ctx, parsed);
      return 0;
    } finally {
      await transport.close();
    }
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`${error.message}`);
      return 2;
    }
    if (error instanceof ApiFailure) {
      io.err(`Error: ${error.message} (${error.code})${error.hint === undefined ? '' : `\n${error.hint}`}`);
      return 1;
    }
    throw error;
  }
}
