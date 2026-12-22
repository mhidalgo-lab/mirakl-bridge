// SPDX-License-Identifier: Apache-2.0
// `admin config export|import` (P8-05, ADR-0031): the configuration of a team server as a portable file. Local database
// only: opening and re-sealing secrets needs the master key, and no admin API route carries a passphrase or a file.
// The passphrase comes from a hidden prompt, standard input or an environment variable, never argv. The file is made
// with mode 0600 and never printed.
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync } from 'node:fs';
import {
  CONFIG_FILE_MAX_BYTES,
  ConfigFileError,
  exportConfig,
  type ImportPlan,
  importConfig,
} from '@mirakl-bridge/http-app';
import { StorageError } from '@mirakl-bridge/storage';
import { ConfigError, present } from '../config.ts';
import { adminLogger, openRuntime, type Runtime } from '../serve/boot.ts';
import { parseServeEnv } from '../serve/env.ts';
import { type Parsed, parseFlags, UsageError } from './args.ts';
import type { AdminIo } from './index.ts';
import { refuseDatabaseFile, writePrivate } from './migrate.ts';
import { readSecret } from './secret.ts';
import { chooseTarget } from './transport.ts';

const PASSPHRASE_FLAGS = { 'passphrase-stdin': 'boolean', 'passphrase-env': 'string' } as const;

const wantsPassphrase = (p: Parsed): boolean =>
  p.flags['passphraseStdin'] === true || p.flags['passphraseEnv'] !== undefined;

const passphrase = (io: AdminIo, p: Parsed): Promise<string> =>
  readSecret(
    {
      stdin: p.flags['passphraseStdin'] as boolean | undefined,
      env: p.flags['passphraseEnv'] as string | undefined,
    },
    io.env,
    io.stdin,
    (t) => io.err(t.replace(/\n$/, '')),
    'passphrase',
  );

/** Refuses a remote target and unexpected arguments before anything is read or opened. */
function check(io: AdminIo, p: Parsed, command: string): void {
  if (p.positionals.length > 0) throw new UsageError(`admin ${command} takes options only.`);
  if (chooseTarget(p.flags as { remote?: boolean; local?: boolean }, io.env) === 'remote')
    throw new UsageError(
      `admin ${command} works on the local database only (run it where the server's database is; --local ignores MB_ADMIN_URL).`,
    );
}

async function withRuntime<T>(io: AdminIo, run: (runtime: Runtime) => Promise<T>): Promise<T> {
  const config = parseServeEnv(io.env, { mode: 'admin' });
  if (config.masterKey === undefined)
    throw new ConfigError('MB_MASTER_KEY is not set. Local commands need the master key of the database.');
  const runtime = await openRuntime(config, { verify: false, logger: adminLogger(config, io.env) });
  try {
    return await run(runtime);
  } catch (error) {
    if (error instanceof ConfigFileError)
      throw new ConfigError(error.message.split('\n').map(terminalSafe).join('\n'));
    if (error instanceof StorageError)
      throw new ConfigError(
        'The database refused the import (it may have changed meanwhile), so nothing was changed. Run it again.',
      );
    throw error;
  } finally {
    await runtime.close();
  }
}

async function exportFile(io: AdminIo, args: readonly string[]): Promise<number> {
  const p = parseFlags(args, {
    out: 'string',
    'include-secrets': 'boolean',
    force: 'boolean',
    ...PASSPHRASE_FLAGS,
  });
  check(io, p, 'config export');
  const out = p.flags['out'];
  const force = p.flags['force'] === true;
  if (typeof out !== 'string' || out === '-')
    throw new UsageError('admin config export needs --out FILE (the file to create).');
  const secrets = p.flags['includeSecrets'] === true;
  if (secrets !== wantsPassphrase(p))
    throw new UsageError(
      secrets
        ? '--include-secrets needs a passphrase: add --passphrase-stdin or --passphrase-env NAME.'
        : 'A passphrase is only used with --include-secrets.',
    );
  refuseDatabaseFile(out, io.env['MB_DATABASE']);
  if (existsSync(out) && !force)
    throw new UsageError(`${out} already exists. Choose another name or pass --force to replace it.`);
  let phrase: string | undefined;
  if (secrets) {
    phrase = await passphrase(io, p);
    // Typed by hand: a typo would make the file unreadable for good.
    if (p.flags['passphraseStdin'] === true && io.stdin?.isTTY === true) {
      io.err('Type the passphrase again.');
      if ((await passphrase(io, p)) !== phrase) throw new UsageError('The two passphrases differ.');
    }
  }
  return withRuntime(io, async (runtime) => {
    const result = await exportConfig(runtime.deps, phrase);
    writePrivate(out, result.text, force, io.err, io.env['MB_DATABASE']);
    const counts = Object.entries(result.counts)
      .map(([k, n]) => `${n} ${k}`)
      .join(', ');
    if (p.flags['json'] === true)
      io.out(JSON.stringify({ file: out, secrets: result.secrets, ...result.counts }, null, 2));
    else io.out(`Wrote ${counts} to ${out} (mode 0600), ${result.secrets ? 'with' : 'without'} secrets.`);
    io.err(
      result.secrets
        ? 'The secrets are sealed under the passphrase: anyone with the file can try to guess it, so keep the file private and use a long passphrase.'
        : 'The file holds no secrets and is not authenticated: it names instances, workspaces and people, so keep it private and check it before importing.',
    );
    return 0;
  });
}

/** One regular file, read through one descriptor, never more than the cap. */
function readCapped(path: string): string {
  let fd: number | undefined;
  try {
    // O_NONBLOCK: opening a pipe must not hang.
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const info = fstatSync(fd);
    if (!info.isFile()) throw new UsageError('--in must be a regular file.');
    if (info.size > CONFIG_FILE_MAX_BYTES)
      throw new UsageError(`The file is larger than ${CONFIG_FILE_MAX_BYTES} bytes.`);
    return readFileSync(fd, 'utf8');
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError('--in could not be read.');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Text of a file or of the database, safe for a terminal: control, format (bidi, zero width) and line-separator
 * characters are written as `\uXXXX`. Applied to JSON output too, where the escape means the same character.
 */
export const terminalSafe = (text: string): string =>
  text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) =>
    Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, '0')}`).join(
      '',
    ),
  );

/** One value on one line: strings quoted, so a space or an empty text is seen for what it is. */
const value = (v: unknown): string => terminalSafe(JSON.stringify(v) ?? 'none');

function details(item: ImportPlan['items'][number]): string[] {
  return [
    ...Object.entries(item.values ?? {}).map(([k, v]) => `    ${k}: ${value(v)}`),
    ...(item.changes ?? []).map((c) => `    ${c.field}: ${value(c.from)} -> ${value(c.to)}`),
  ];
}

function show(io: AdminIo, plan: ImportPlan, json: boolean): void {
  if (json) {
    // Line breaks of the layout stay; those inside strings are already escaped by JSON.
    io.out(JSON.stringify(plan, null, 2).split('\n').map(terminalSafe).join('\n'));
    return;
  }
  for (const item of plan.items) {
    const reason = item.reason === undefined ? '' : `  (${item.reason})`;
    io.out([terminalSafe(`${item.action} ${item.kind} ${item.name}${reason}`), ...details(item)].join('\n'));
  }
  const section = (title: string, lines: readonly string[]): void => {
    if (lines.length > 0) io.out([title, ...lines.map((l) => `  ${terminalSafe(l)}`)].join('\n'));
  };
  section('Switches this file turns on (--allow-switches):', plan.switches);
  section('Wider access this file gives (--allow-wider-access):', plan.wider);
}

async function importFile(io: AdminIo, args: readonly string[]): Promise<number> {
  const p = parseFlags(args, {
    in: 'string',
    apply: 'boolean',
    update: 'boolean',
    'allow-switches': 'boolean',
    'allow-wider-access': 'boolean',
    ...PASSPHRASE_FLAGS,
  });
  check(io, p, 'config import');
  const file = p.flags['in'];
  if (typeof file !== 'string') throw new UsageError('admin config import needs --in FILE.');
  const text = readCapped(file);
  const phrase = wantsPassphrase(p) ? await passphrase(io, p) : undefined;
  const apply = p.flags['apply'] === true;
  return withRuntime(io, async (runtime) => {
    const plan = await importConfig(runtime.deps, text, {
      ...(present(phrase) ? { passphrase: phrase } : {}),
      apply,
      update: p.flags['update'] === true,
      allowSwitches: p.flags['allowSwitches'] === true,
      allowWiderAccess: p.flags['allowWiderAccess'] === true,
    });
    show(io, plan, p.flags['json'] === true);
    if (!plan.authenticated)
      io.err('This file is not protected by a passphrase: nothing proves who wrote it. Check every line.');
    const count = (action: string): number => plan.items.filter((i) => i.action === action).length;
    const summary = `${count('create')} to create, ${count('update')} to update, ${count('unchanged')} unchanged, ${count('skip')} skipped`;
    if (!plan.applied)
      io.err(`Dry run (${summary}): nothing was changed. Run again with --apply to make these changes.`);
    else {
      io.err(`Applied: ${summary.replace('to create', 'created').replace('to update', 'updated')}.`);
      if (plan.items.some((i) => i.kind === 'credential' && (i.action === 'create' || i.action === 'update')))
        io.err(
          'Imported secrets were not tried against their instance: run `admin credential validate <name>`.',
        );
    }
    return 0;
  });
}

export async function configCommand(io: AdminIo, args: readonly string[]): Promise<number> {
  const [verb] = args;
  if (verb === 'export') return exportFile(io, args.slice(1));
  if (verb === 'import') return importFile(io, args.slice(1));
  throw new UsageError('admin config takes export or import. Run `mirakl-bridge admin help`.');
}
