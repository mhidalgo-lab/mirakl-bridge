// SPDX-License-Identifier: Apache-2.0
// Moving a team server's database from one place to another (P3-10, ADR-0021): `exportDatabase` reads every table
// that matters from a source `SqlDriver` into a plain JSON bundle; `renderImportSql` turns a bundle into one SQL file
// that D1 (or any SQLite) applies atomically. Runtime-free, like the rest of this package.
//
// The bundle is SENSITIVE: it holds token hashes, sealed secrets, user emails and the audit trail. Callers write it with
// mode 0600 and never print it. Secrets stay sealed: the caller re-wraps each data key under the target master key
// between export and rendering (apps/cli), so no plaintext secret exists in a bundle or a SQL file at any point.
//
// "Stale" is decided in three places, the last of them by the target database itself:
//   - the bundle's schema version must equal the code's SCHEMA_VERSION (checked at export, at rendering, and in the SQL);
//   - the bundle must be younger than a limit (checked at rendering, and in the SQL against the database's own clock);
//   - the target must be empty (no users, identities, instances, credentials, workspaces, grants, OAuth clients or tokens), checked in the SQL.
// A guard that fails aborts the whole import: D1 runs a SQL file as one transaction.
import { SCHEMA_VERSION } from './migrations.ts';
import type { SqlDriver, SqlRow, SqlValue } from './types.ts';

export const EXPORT_FORMAT = 'mirakl-bridge-export';
// 2: the bundle carries `oauth_clients` (ADR-0023; schema 4). Never `oauth_codes` or `oauth_tokens`: after a move,
// OAuth clients refresh their tokens, fail, and the person consents again. The device rows travel in `tokens`.
export const EXPORT_VERSION = 2;
/** Default longest age of an export when it is applied. */
export const DEFAULT_MAX_AGE_MS: number = 24 * 60 * 60 * 1000;

/** Tables in the order they are inserted (parents first). The limiter tables and schema_migrations are never moved. */
export type TransferTable =
  | 'instances'
  | 'users'
  | 'identities'
  | 'credentials'
  | 'workspaces'
  | 'grants'
  | 'oauth_clients'
  | 'tokens'
  | 'audit'
  | 'settings';
export const TRANSFER_TABLES: readonly TransferTable[] = [
  'instances',
  'users',
  'identities',
  'credentials',
  'workspaces',
  'grants',
  'oauth_clients',
  'tokens',
  'audit',
  'settings',
];

const KEYSET: Readonly<Record<TransferTable, string>> = {
  instances: 'id',
  users: 'id',
  identities: 'id',
  credentials: 'id',
  workspaces: 'id',
  grants: 'id',
  oauth_clients: 'id',
  tokens: 'id',
  audit: 'seq',
  settings: 'key',
};
/** Settings that belong to one server and are not moved: the setup code and the rotation progress. */
const SKIPPED_SETTINGS = ['bootstrap.code', 'rotation.status'];
const PAGE = 500;

export interface TableData {
  readonly columns: readonly string[];
  readonly rows: ReadonlyArray<readonly SqlValue[]>;
}

export interface ExportBundle {
  readonly format: typeof EXPORT_FORMAT;
  readonly version: typeof EXPORT_VERSION;
  readonly schemaVersion: number;
  /** Epoch milliseconds, from the exporting machine's clock. */
  readonly createdAt: number;
  readonly auditIncluded: boolean;
  readonly tables: Readonly<Record<TransferTable, TableData>>;
}

export class TransferError extends Error {
  readonly code: 'schema' | 'changed' | 'stale' | 'invalid';
  constructor(code: TransferError['code'], message: string) {
    super(message);
    this.name = 'TransferError';
    this.code = code;
  }
}

const IDENT = /^[a-z][a-z0-9_]{0,40}$/;

async function schemaVersionOf(driver: SqlDriver): Promise<number> {
  try {
    const rows = await driver.all({ sql: 'SELECT MAX(version) AS v FROM schema_migrations' });
    return Number(rows[0]?.['v'] ?? 0);
  } catch {
    return 0;
  }
}

/** What changes when the server is used: row counts, the newest audit row, the newest token use. */
async function fingerprint(driver: SqlDriver): Promise<string> {
  const parts: string[] = [];
  for (const t of TRANSFER_TABLES) {
    const r = await driver.all({ sql: `SELECT COUNT(*) AS n FROM ${t}` });
    parts.push(`${t}=${Number(r[0]?.['n'] ?? 0)}`);
  }
  const a = await driver.all({ sql: 'SELECT COALESCE(MAX(seq), 0) AS m FROM audit' });
  const t = await driver.all({ sql: 'SELECT COALESCE(MAX(last_used_at), 0) AS m FROM tokens' });
  parts.push(`audit.seq=${Number(a[0]?.['m'] ?? 0)}`, `tokens.used=${Number(t[0]?.['m'] ?? 0)}`);
  return parts.join(';');
}

function plain(row: SqlRow): SqlValue[] {
  return Object.values(row).map((v) => (typeof v === 'bigint' ? Number(v) : (v as SqlValue)));
}

/**
 * Reads the tables into a bundle. Refuses a database whose schema is not this code's (`schema`), and one that changed
 * while it was being read (`changed`: the server was still in use; stop it first).
 */
export async function exportDatabase(
  driver: SqlDriver,
  options: { readonly now: number; readonly skipAudit?: boolean },
): Promise<ExportBundle> {
  const version = await schemaVersionOf(driver);
  if (version !== SCHEMA_VERSION)
    throw new TransferError(
      'schema',
      version > SCHEMA_VERSION
        ? `The database was written by a newer mirakl-bridge (schema ${version}; this one has ${SCHEMA_VERSION}). Use a newer version to export it.`
        : `The database has an older schema (${version}; this mirakl-bridge has ${SCHEMA_VERSION}). Run any local admin command once (for example \`mirakl-bridge admin user list\`) to migrate it, then export again.`,
    );
  const before = await fingerprint(driver);
  const tables = {} as Record<TransferTable, TableData>;
  for (const table of TRANSFER_TABLES) {
    if (table === 'audit' && options.skipAudit === true) {
      tables[table] = { columns: [], rows: [] };
      continue;
    }
    const key = KEYSET[table];
    let columns: string[] = [];
    const rows: SqlValue[][] = [];
    let after: SqlValue | undefined;
    for (;;) {
      const page = await driver.all({
        sql: `SELECT * FROM ${table}${after === undefined ? '' : ` WHERE ${key} > ?`} ORDER BY ${key} LIMIT ${PAGE}`,
        ...(after === undefined ? {} : { params: [after] }),
      });
      if (page.length === 0) break;
      if (columns.length === 0) columns = Object.keys(page[0] as SqlRow);
      for (const row of page) {
        if (table === 'settings' && SKIPPED_SETTINGS.includes(String(row['key']))) continue;
        rows.push(plain(row));
      }
      const last = page[page.length - 1] as SqlRow;
      after = last[key] as SqlValue;
      if (page.length < PAGE) break;
    }
    tables[table] = { columns, rows };
  }
  if ((await fingerprint(driver)) !== before)
    throw new TransferError(
      'changed',
      'The database changed while it was being exported: the server is still in use. Stop `mirakl-bridge serve` (and anything else that writes to it), then export again.',
    );
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    schemaVersion: version,
    createdAt: options.now,
    auditIncluded: options.skipAudit !== true,
    tables,
  };
}

/** Checks the shape of a bundle read from a file. Messages never repeat a value from the file. */
export function parseBundle(text: string): ExportBundle {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new TransferError('invalid', 'The file is not a mirakl-bridge export (not JSON).');
  }
  const b = json as Partial<ExportBundle> | null;
  if (b === null || typeof b !== 'object' || b.format !== EXPORT_FORMAT || b.version !== EXPORT_VERSION)
    throw new TransferError(
      'invalid',
      'The file is not a mirakl-bridge export of a version this tool reads.',
    );
  if (
    !Number.isSafeInteger(b.schemaVersion) ||
    !Number.isSafeInteger(b.createdAt) ||
    typeof b.tables !== 'object' ||
    b.tables === null
  )
    throw new TransferError('invalid', 'The export header is damaged.');
  for (const table of TRANSFER_TABLES) {
    const t = (b.tables as Record<string, TableData | undefined>)[table];
    if (t === undefined || !Array.isArray(t.columns) || !Array.isArray(t.rows))
      throw new TransferError('invalid', `The export has no usable "${table}" table.`);
    if (!t.columns.every((c) => typeof c === 'string' && IDENT.test(c)))
      throw new TransferError('invalid', `The export's "${table}" table has an unacceptable column name.`);
    for (const row of t.rows) {
      if (!Array.isArray(row) || row.length !== t.columns.length || !row.every(isValue))
        throw new TransferError('invalid', `A row of the export's "${table}" table is damaged.`);
    }
  }
  return b as ExportBundle;
}
const isValue = (v: unknown): v is SqlValue =>
  v === null || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));

/** A SQL literal on one line. Anything beyond printable ASCII goes through hex, so no quoting or line-break surprise. */
function literal(v: SqlValue): string {
  if (v === null) return 'NULL';
  if (typeof v === 'number') return String(v);
  if (/^[\x20-\x7e]*$/.test(v)) return `'${v.replaceAll("'", "''")}'`;
  const hex = Array.from(new TextEncoder().encode(v), (b) => b.toString(16).padStart(2, '0')).join('');
  return `CAST(x'${hex}' AS TEXT)`;
}

export interface RenderOptions {
  /** The export must not be older than this when it is applied. Default 24 hours. */
  readonly maxAgeMs?: number;
  /** The clock of the machine rendering the file, to refuse an export that is already too old. */
  readonly now: number;
}

/**
 * The import as SQL, one statement per line, to run on a target whose schema is current and which holds no records.
 * The first statements are guards written as one NOT NULL insert: a guard that fails names itself in the database's
 * error (`schema_version_matches`, `target_is_empty`, `export_is_fresh`) and the whole file is rolled back.
 */
export function renderImportSql(bundle: ExportBundle, options: RenderOptions): string {
  const maxAge = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  if (bundle.schemaVersion !== SCHEMA_VERSION)
    throw new TransferError(
      'stale',
      `The export has schema version ${bundle.schemaVersion} and this mirakl-bridge writes ${SCHEMA_VERSION}. Export again with the version you deploy.`,
    );
  const age = options.now - bundle.createdAt;
  if (age > maxAge || age < -5 * 60_000)
    throw new TransferError(
      'stale',
      `The export is ${age < 0 ? 'dated in the future' : `${Math.floor(age / 3_600_000)} hours old (the limit is ${Math.floor(maxAge / 3_600_000)})`}. Stop the server, export again and import at once.`,
    );
  const lines: string[] = [
    '-- mirakl-bridge import. Sensitive: token hashes, sealed secrets, audit. Keep private, delete after use.',
    'CREATE TABLE _mb_import_check (schema_version_matches INTEGER NOT NULL, target_is_empty INTEGER NOT NULL, export_is_fresh INTEGER NOT NULL);',
    `INSERT INTO _mb_import_check SELECT CASE WHEN (SELECT COALESCE(MAX(version), 0) FROM schema_migrations) = ${bundle.schemaVersion} THEN 1 END, CASE WHEN (SELECT COUNT(*) FROM users) + (SELECT COUNT(*) FROM identities) + (SELECT COUNT(*) FROM instances) + (SELECT COUNT(*) FROM credentials) + (SELECT COUNT(*) FROM workspaces) + (SELECT COUNT(*) FROM grants) + (SELECT COUNT(*) FROM oauth_clients) + (SELECT COUNT(*) FROM tokens) = 0 THEN 1 END, CASE WHEN CAST(strftime('%s', 'now') AS INTEGER) * 1000 <= ${bundle.createdAt + maxAge} THEN 1 END;`,
  ];
  for (const table of TRANSFER_TABLES) {
    const t = bundle.tables[table];
    if (t.rows.length === 0) continue;
    const head = `INSERT INTO ${table} (${t.columns.join(', ')}) VALUES (`;
    for (const row of t.rows) lines.push(`${head}${row.map(literal).join(', ')});`);
  }
  lines.push('DROP TABLE _mb_import_check;');
  return `${lines.join('\n')}\n`;
}

/** The statements of a rendered file (comment lines dropped), for drivers that take statements rather than a script. */
export function sqlStatements(sql: string): string[] {
  return sql
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('--'))
    .map((l) => l.replace(/;$/, ''));
}

/** Row counts by table, for a summary that prints no data. */
export function bundleCounts(bundle: ExportBundle): Record<TransferTable, number> {
  return Object.fromEntries(TRANSFER_TABLES.map((t) => [t, bundle.tables[t].rows.length])) as Record<
    TransferTable,
    number
  >;
}
