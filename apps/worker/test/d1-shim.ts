// SPDX-License-Identifier: Apache-2.0
// Stands in for `@mirakl-bridge/storage-sqlite` when the Phase 2 suites run under workerd: the same function names,
// backed by the test D1 database. Each storage it opens starts from an empty database (every table dropped before its
// first statement), so a harness sees what an in-memory SQLite database would give it. Harnesses of one test file run
// one after another, as they do on Node.

import { env } from 'cloudflare:workers';
import type { SqlDriver, SqlStorageOptions, Storage } from '@mirakl-bridge/storage';
import { createSqlStorage } from '@mirakl-bridge/storage';
import { openD1Driver } from '@mirakl-bridge/storage-d1';

type Db = Parameters<typeof openD1Driver>[0];

/** The test D1 database, emptied. */
export async function emptyD1(): Promise<Db> {
  const db = (env as unknown as { DB: Db }).DB;
  const { results } = await db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'",
    )
    .all();
  const names = (results ?? []).map((r) => String(r['name']));
  if (names.length > 0)
    await db.batch([
      db.prepare('PRAGMA defer_foreign_keys = ON'),
      ...names.map((n) => db.prepare(`DROP TABLE IF EXISTS "${n.replaceAll('"', '""')}"`)),
    ]);
  return db;
}

/** A driver whose first statement waits until the database has been emptied. */
export function freshD1Driver(): SqlDriver {
  let ready: Promise<SqlDriver> | undefined;
  const driver = (): Promise<SqlDriver> => {
    ready ??= emptyD1().then((db) => openD1Driver(db));
    return ready;
  };
  return {
    all: async (s) => (await driver()).all(s),
    run: async (s) => (await driver()).run(s),
    batch: async (s) => (await driver()).batch(s),
    close: async () => {},
  };
}

export function openSqliteDriver(_path: string): SqlDriver {
  return freshD1Driver();
}

export function openSqliteStorage(_path: string, options: SqlStorageOptions = {}): Storage {
  return createSqlStorage(freshD1Driver(), options);
}
