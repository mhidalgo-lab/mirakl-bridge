// SPDX-License-Identifier: Apache-2.0
// `admin export` and `admin import-sql`: move a `serve` database to a Cloudflare Worker (P3-10, ADR-0021).
//
//   admin export --out export.json          reads the SQLite file (MB_DATABASE); secrets stay sealed under the old key
//   admin import-sql --in export.json --out import.sql
//                                           re-wraps every data key under the Worker's master key (the old keys come from
//                                           MB_MASTER_KEY / MB_MASTER_KEY_PREVIOUS, the new one from MB_TARGET_MASTER_KEY or
//                                           --target-key-file) and writes SQL for `wrangler d1 execute --remote --file`
//
// Both files are sensitive (token hashes, sealed secrets, emails, audit): they are created with mode 0600, never
// overwritten without --force, and never printed. Plaintext secrets are never produced: a data key passes through memory
// from one wrapping to the other and nothing is decrypted. The SQL refuses a stale export (see storage/transfer.ts).
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  credentialAad,
  KeyError,
  type Keyring,
  loadKeyring,
  parseMasterKey,
  rewrapBetween,
} from '@mirakl-bridge/auth';
import {
  bundleCounts,
  DEFAULT_MAX_AGE_MS,
  type ExportBundle,
  exportDatabase,
  parseBundle,
  renderImportSql,
  type SealedSecret,
  TRANSFER_TABLES,
  TransferError,
} from '@mirakl-bridge/storage';
import { openSqliteDriver } from '@mirakl-bridge/storage-sqlite';
import { ConfigError, type Env, present } from '../config.ts';
import { parseFlags, UsageError } from './args.ts';

export interface MigrateIo {
  readonly env: Env;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly now?: () => number;
}

const MAX_FILE_BYTES = 1024 * 1024 * 1024;

/** The real path of a file that may not exist yet: the real folder and the name. */
function located(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    try {
      return join(realpathSync(dirname(path)), basename(path));
    } catch {
      return resolve(path);
    }
  }
}

const identity = (path: string): string | undefined => {
  try {
    const info = statSync(path, { bigint: true });
    return `${info.dev}:${info.ino}`;
  } catch {
    return undefined;
  }
};

/** Where a symlink points, even when nothing is there yet. */
function linkTarget(path: string): string | undefined {
  try {
    return located(resolve(dirname(path), readlinkSync(path)));
  } catch {
    return undefined;
  }
}

/**
 * Refuses an output file that is the database or one of the files SQLite keeps beside it, by name or through a symlink
 * or a hard link: writing there would destroy the server's data.
 */
export function refuseDatabaseFile(path: string, database: string | undefined): void {
  if (!present(database)) return;
  const names = [resolve(database), located(database)].flatMap((db) =>
    ['', '-wal', '-shm', '-journal'].map((suffix) => `${db}${suffix}`),
  );
  const same = identity(path);
  const link = linkTarget(path);
  const here = [resolve(path), located(path), ...(link === undefined ? [] : [link])];
  if (names.some((n) => here.includes(n) || (same !== undefined && identity(n) === same)))
    throw new UsageError(`${path} is the database (MB_DATABASE) or one of its files. Choose another name.`);
}

/**
 * Writes a new private file; an existing one is replaced only with --force, by renaming a complete temporary file of
 * the same folder over it, so the old content stays until the new one is whole.
 */
export function writePrivate(
  path: string,
  content: string,
  force: boolean,
  warn: (text: string) => void,
  database: string | undefined,
): void {
  refuseDatabaseFile(path, database);
  const target = force ? `${path}.${randomBytes(6).toString('hex')}.tmp` : path;
  try {
    writeFileSync(target, content, { mode: 0o600, flag: 'wx' });
    // The mode asked for is narrowed by the umask only; set it exactly.
    if (process.platform !== 'win32') chmodSync(target, 0o600);
    if (force) renameSync(target, path);
  } catch (error) {
    if (force) rmSync(target, { force: true });
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new UsageError(`${path} already exists. Choose another name or pass --force to replace it.`);
    throw new UsageError(
      `${path} could not be written (${(error as NodeJS.ErrnoException).code ?? 'error'}).`,
    );
  }
  if (process.platform === 'win32')
    warn('On Windows the file mode is not enforced: restrict the file to your account yourself.');
}

function countsLine(bundle: ExportBundle): string {
  const c = bundleCounts(bundle);
  return TRANSFER_TABLES.filter((t) => c[t] > 0)
    .map((t) => `${c[t]} ${t}`)
    .join(', ');
}

export async function exportCommand(io: MigrateIo, args: readonly string[]): Promise<number> {
  const { flags, positionals } = parseFlags(args, {
    out: 'string',
    'skip-audit': 'boolean',
    force: 'boolean',
  });
  if (positionals.length > 0) throw new UsageError('admin export takes options only.');
  if (flags['remote'] === true) throw new UsageError('admin export works on the local database only.');
  const out = flags['out'];
  if (typeof out !== 'string')
    throw new UsageError('admin export needs --out FILE (the export file to create).');
  const dbPath = io.env['MB_DATABASE'];
  if (!present(dbPath))
    throw new ConfigError('MB_DATABASE is not set. Set it to the SQLite file of the server to export.');
  if (!existsSync(dbPath) || !statSync(dbPath).isFile())
    throw new ConfigError('MB_DATABASE does not point at an existing file.');
  refuseDatabaseFile(out, dbPath);
  if (existsSync(out) && flags['force'] !== true)
    throw new UsageError(`${out} already exists. Choose another name or pass --force to replace it.`);
  const driver = openSqliteDriver(dbPath);
  let bundle: ExportBundle;
  try {
    bundle = await exportDatabase(driver, {
      now: (io.now ?? Date.now)(),
      skipAudit: flags['skipAudit'] === true,
    });
  } catch (error) {
    if (error instanceof TransferError) throw new ConfigError(error.message);
    throw error;
  } finally {
    await driver.close();
  }
  writePrivate(out, JSON.stringify(bundle), flags['force'] === true, io.err, dbPath);
  io.out(`Exported ${countsLine(bundle)} to ${out} (mode 0600).`);
  io.err(
    'The file holds sealed secrets, token hashes, emails and the audit trail: keep it private and delete it after the import. It is only valid while this database is unchanged: keep the server stopped until the Worker works, and export again if anything was written meanwhile.',
  );
  return 0;
}

function keyProblem(what: string, error: KeyError): ConfigError {
  return new ConfigError(`${what}: ${error.message} ${error.hint}`);
}

/** The target key: MB_TARGET_MASTER_KEY, or the `MB_MASTER_KEY=` line (or a bare key) of a file. Never an argument. */
function targetKey(io: MigrateIo, file: string | undefined): string {
  if (file !== undefined) {
    if (present(io.env['MB_TARGET_MASTER_KEY']))
      throw new UsageError('Give the target key with --target-key-file or MB_TARGET_MASTER_KEY, not both.');
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      throw new UsageError('--target-key-file could not be read.');
    }
    const line = text
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith('MB_MASTER_KEY=') || /^v\d+:/.test(l));
    if (line === undefined) throw new ConfigError('The target key file has no MB_MASTER_KEY=v<N>:... line.');
    return line.startsWith('MB_MASTER_KEY=') ? line.slice('MB_MASTER_KEY='.length) : line;
  }
  const value = io.env['MB_TARGET_MASTER_KEY'];
  if (!present(value))
    throw new ConfigError(
      "The Worker's master key is needed: set MB_TARGET_MASTER_KEY, or pass --target-key-file (the file `pnpm cf:setup` wrote).",
    );
  return value;
}

export async function importSqlCommand(io: MigrateIo, args: readonly string[]): Promise<number> {
  const { flags, positionals } = parseFlags(args, {
    in: 'string',
    out: 'string',
    'target-key-file': 'string',
    'max-age-hours': 'number',
    force: 'boolean',
  });
  if (positionals.length > 0) throw new UsageError('admin import-sql takes options only.');
  if (flags['remote'] === true) throw new UsageError('admin import-sql works on files only.');
  const inFile = flags['in'];
  const outFile = flags['out'];
  if (typeof inFile !== 'string' || typeof outFile !== 'string')
    throw new UsageError('admin import-sql needs --in EXPORT_FILE and --out SQL_FILE.');
  const maxHours = (flags['maxAgeHours'] as number | undefined) ?? DEFAULT_MAX_AGE_MS / 3_600_000;
  if (maxHours < 1 || maxHours > 168) throw new UsageError('--max-age-hours must be from 1 to 168.');
  if (existsSync(outFile) && flags['force'] !== true)
    throw new UsageError(`${outFile} already exists. Choose another name or pass --force to replace it.`);
  if (!present(io.env['MB_MASTER_KEY']))
    throw new ConfigError(
      'MB_MASTER_KEY is not set. It must be the master key of the server being exported (with MB_MASTER_KEY_PREVIOUS if some secrets are still on an older key).',
    );
  let text: string;
  let fd: number | undefined;
  try {
    // One open file: its size is checked and its bytes read through the same descriptor (no check-then-read race).
    fd = openSync(inFile, 'r');
    if (fstatSync(fd).size > MAX_FILE_BYTES) throw new UsageError('The export file is too large.');
    text = readFileSync(fd, 'utf8');
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError('--in could not be read.');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  let bundle: ExportBundle;
  try {
    bundle = parseBundle(text);
  } catch (error) {
    if (error instanceof TransferError) throw new ConfigError(error.message);
    throw error;
  }
  let source: Keyring;
  let target: Keyring;
  try {
    source = await loadKeyring({
      current: io.env['MB_MASTER_KEY'] as string,
      ...(present(io.env['MB_MASTER_KEY_PREVIOUS']) ? { previous: io.env['MB_MASTER_KEY_PREVIOUS'] } : {}),
    });
  } catch (error) {
    if (error instanceof KeyError) throw keyProblem('The source master key', error);
    throw error;
  }
  try {
    const key = targetKey(io, flags['targetKeyFile'] as string | undefined);
    parseMasterKey(key);
    target = await loadKeyring({ current: key });
  } catch (error) {
    if (error instanceof KeyError) throw keyProblem('The target master key', error);
    throw error;
  }

  // Re-wrap every data key. Nothing is decrypted; one bad row is reported with the rest and nothing is written.
  const creds = bundle.tables.credentials;
  const col = (name: string): number => creds.columns.indexOf(name);
  const [iId, iName, iInstance, iRole, iSealed, iKv] = [
    'id',
    'name',
    'instance_id',
    'role',
    'sealed',
    'kv',
  ].map(col) as [number, number, number, number, number, number];
  if (creds.rows.length > 0 && [iId, iName, iInstance, iRole, iSealed, iKv].some((i) => i < 0))
    throw new ConfigError('The export has an unexpected credentials table.');
  const failures: string[] = [];
  const rows: Array<Array<string | number | null>> = [];
  for (const row of creds.rows) {
    try {
      const sealed = JSON.parse(String(row[iSealed])) as SealedSecret;
      const moved = await rewrapBetween(
        source,
        target,
        sealed,
        credentialAad({
          id: String(row[iId]),
          instanceId: String(row[iInstance]),
          role: String(row[iRole]) as 'operator',
        }),
      );
      const next = [...row];
      next[iSealed] = JSON.stringify(moved);
      next[iKv] = moved.kv;
      rows.push(next);
    } catch (error) {
      failures.push(
        `${String(row[iName])} (${String(row[iId])}): ${error instanceof KeyError ? error.code : 'unreadable record'}`,
      );
    }
  }
  if (failures.length > 0)
    throw new ConfigError(
      `${failures.length} secret(s) could not be re-wrapped, so nothing was written: ${failures.slice(0, 10).join('; ')}${failures.length > 10 ? '; …' : ''}. Check MB_MASTER_KEY and MB_MASTER_KEY_PREVIOUS against the key that sealed them.`,
    );
  const moved: ExportBundle = {
    ...bundle,
    tables: { ...bundle.tables, credentials: { columns: creds.columns, rows } },
  };
  let sql: string;
  try {
    sql = renderImportSql(moved, { now: (io.now ?? Date.now)(), maxAgeMs: maxHours * 3_600_000 });
  } catch (error) {
    if (error instanceof TransferError) throw new ConfigError(error.message);
    throw error;
  }
  writePrivate(outFile, sql, flags['force'] === true, io.err, io.env['MB_DATABASE']);
  io.out(
    `Wrote ${outFile} (mode 0600) with ${countsLine(moved)}; ${rows.length} secret(s) re-wrapped under the target key.`,
  );
  io.err(
    `Apply it to the empty D1 database of the Worker (see docs/guide/cloudflare.md):\n  pnpm --filter @mirakl-bridge/worker exec wrangler d1 execute <database> --remote --config wrangler.deploy.jsonc --file <path to ${outFile}>\nIt is refused when the export is older than ${maxHours} hours, when the Worker's schema differs, or when the database already holds records. Delete both files afterwards.`,
  );
  return 0;
}
