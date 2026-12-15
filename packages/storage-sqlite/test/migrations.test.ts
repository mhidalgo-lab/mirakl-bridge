// SPDX-License-Identifier: Apache-2.0

import { createSqlStorage, MIGRATIONS, SCHEMA_VERSION, StorageError } from '@mirakl-bridge/storage';
import { describe, expect, it } from 'vitest';
import { openSqliteDriver } from '../src/index.ts';

const names = async (d: ReturnType<typeof openSqliteDriver>, type: string): Promise<string[]> =>
  (
    await d.all({
      sql: 'SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE ? ORDER BY name',
      params: [type, 'sqlite_%'],
    })
  ).map((r) => String(r['name']));

describe('migrations', () => {
  it('are numbered 1..n without gaps', () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual(MIGRATIONS.map((_, i) => i + 1));
    expect(SCHEMA_VERSION).toBe(MIGRATIONS.length);
  });

  it('run every step from an empty database and leave the final schema', async () => {
    const d = openSqliteDriver(':memory:');
    const s = createSqlStorage(d);
    expect(await s.migrate()).toEqual({ from: 0, to: SCHEMA_VERSION });
    expect(await s.schemaVersion()).toBe(SCHEMA_VERSION);
    const rows = await d.all({ sql: 'SELECT version FROM schema_migrations ORDER BY version' });
    expect(rows.map((r) => Number(r['version']))).toEqual(MIGRATIONS.map((m) => m.version));
    expect(await names(d, 'table')).toEqual(
      [
        'audit',
        'credentials',
        'grants',
        'instances',
        'limit_backoff',
        'limit_leases',
        'limit_windows',
        'schema_migrations',
        'settings',
        'tokens',
        'users',
        'workspaces',
      ].sort(),
    );
    const idx = await names(d, 'index');
    for (const i of [
      'tokens_hash',
      'workspaces_slug',
      'users_email',
      'instances_name',
      'credentials_instance_name',
      'grants_workspace_user',
      'audit_workspace',
      'audit_user',
      'credentials_kv',
    ]) {
      expect(idx).toContain(i);
    }
    const fk = await d.all({ sql: 'PRAGMA foreign_keys' });
    expect(Number(fk[0]?.['foreign_keys'])).toBe(1);
    await s.close();
  });

  it('applies each step on its own, in order, and is idempotent', async () => {
    const d = openSqliteDriver(':memory:');
    await d.run({
      sql: 'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY NOT NULL, applied_at INTEGER NOT NULL)',
    });
    for (const m of MIGRATIONS) {
      await d.batch([
        ...m.statements.map((sql) => ({ sql })),
        { sql: 'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', params: [m.version, 0] },
      ]);
    }
    const s = createSqlStorage(d);
    expect(await s.migrate()).toEqual({ from: SCHEMA_VERSION, to: SCHEMA_VERSION });
    await s.close();
  });

  it('refuse a database from a newer server', async () => {
    const d = openSqliteDriver(':memory:');
    const s = createSqlStorage(d);
    await s.migrate();
    await d.run({
      sql: 'INSERT INTO schema_migrations (version, applied_at) VALUES (?, 0)',
      params: [SCHEMA_VERSION + 1],
    });
    await expect(s.migrate()).rejects.toBeInstanceOf(StorageError);
    await s.close();
  });
});
