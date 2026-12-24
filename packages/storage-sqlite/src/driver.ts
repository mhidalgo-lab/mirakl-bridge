// SPDX-License-Identifier: Apache-2.0
// `SqlDriver` on the Node built-in SQLite module. WAL, a busy timeout, foreign keys on. All statements of one process
// go through one async mutex (one writer); a batch is `BEGIN IMMEDIATE … COMMIT`, rolled back on any error, so it
// holds the database write lock from its first statement and never upgrades a read lock (no SQLITE_BUSY deadlock).
// Other processes wait up to the busy timeout. DatabaseSync is synchronous: a waiting lock blocks this process's event
// loop for at most that long.

import { closeSync, openSync, realpathSync, statSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import {
  createSqlStorage,
  type SqlDriver,
  type SqlRow,
  type SqlStatement,
  type SqlStorageOptions,
  type Storage,
} from '@mirakl-bridge/storage';

const MAX_CACHED_STATEMENTS = 512;

export interface SqliteOptions {
  /** How long a statement waits for another process's write lock. Default 5000. */
  readonly busyTimeoutMs?: number;
}

export interface LooseFile {
  readonly file: string;
  /** Permission bits in octal, as `ls` and `chmod` write them: `0644`. */
  readonly mode: string;
}

/**
 * The database file and its `-wal` and `-shm` files that users other than the owner may read or write. It only looks:
 * an operator may have chosen a group mode on purpose, so the caller warns and nothing is changed. A file that is not
 * there or cannot be looked at is left out, and on Windows, where these bits say nothing, so is every file.
 */
export function looseFileModes(path: string, platform: NodeJS.Platform = process.platform): LooseFile[] {
  if (path === ':memory:' || platform === 'win32') return [];
  let real = path;
  try {
    // SQLite names -wal and -shm after the file a link points at.
    real = realpathSync(path);
  } catch {
    return [];
  }
  const out: LooseFile[] = [];
  for (const file of [real, `${real}-wal`, `${real}-shm`]) {
    try {
      const mode = statSync(file).mode & 0o777;
      if ((mode & 0o077) !== 0) out.push({ file, mode: mode.toString(8).padStart(4, '0') });
    } catch {
      // Not there: nothing to report.
    }
  }
  return out;
}

/** `path` is a file (created with mode 0600 on POSIX) or `:memory:`. */
export function openSqliteDriver(path: string, options: SqliteOptions = {}): SqlDriver {
  const busy = options.busyTimeoutMs ?? 5000;
  if (!Number.isInteger(busy) || busy < 0)
    throw new RangeError('busyTimeoutMs must be a non-negative integer');
  if (path !== ':memory:') {
    // Create-if-missing in one call (O_CREAT, no separate existence check): a new database file is private to the
    // server's user, an existing one keeps its mode. SQLite gives its -wal and -shm files the same mode.
    closeSync(openSync(path, 'a', 0o600));
  }
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout = ${busy}`);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA foreign_keys = ON');

  let tail: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => T): Promise<T> => {
    const result = tail.then(fn, fn);
    tail = result.catch(() => undefined);
    return result;
  };
  const bind = (s: SqlStatement): SQLInputValue[] => [...(s.params ?? [])];
  // Compiled statements by SQL text: the storage layer's SQL is a fixed set of texts (values are always parameters),
  // so the cache stays small; the bound is a guard. Compiling was the largest CPU cost of a call.
  const statements = new Map<string, StatementSync>();
  const prepare = (sql: string): StatementSync => {
    let st = statements.get(sql);
    if (st === undefined) {
      st = db.prepare(sql);
      if (statements.size >= MAX_CACHED_STATEMENTS) statements.clear();
      statements.set(sql, st);
    }
    return st;
  };
  let closed = false;

  return {
    all: (s) => exclusive(() => prepare(s.sql).all(...bind(s)) as SqlRow[]),
    run: (s) =>
      exclusive(() => {
        const r = prepare(s.sql).run(...bind(s));
        return { changes: Number(r.changes) };
      }),
    batch: (statements) =>
      exclusive(() => {
        const out: Array<{ changes: number }> = [];
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const s of statements) out.push({ changes: Number(prepare(s.sql).run(...bind(s)).changes) });
          db.exec('COMMIT');
        } catch (e) {
          try {
            db.exec('ROLLBACK');
          } catch {
            // the transaction may already be gone
          }
          throw e;
        }
        return out;
      }),
    close: () =>
      exclusive(() => {
        if (closed) return;
        closed = true;
        statements.clear();
        db.close();
      }),
  };
}

/** The whole storage on a SQLite file; call `migrate()` before use. */
export function openSqliteStorage(
  path: string,
  options: SqliteOptions & Pick<SqlStorageOptions, 'onAudit'> = {},
): Storage {
  const { onAudit, ...driver } = options;
  return createSqlStorage(openSqliteDriver(path, driver), onAudit === undefined ? {} : { onAudit });
}
