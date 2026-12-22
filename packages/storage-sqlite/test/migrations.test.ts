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
        'identities',
        'instances',
        'limit_backoff',
        'limit_leases',
        'limit_windows',
        'oauth_clients',
        'oauth_codes',
        'oauth_tokens',
        'pending_writes',
        'quota_usage',
        'tasks',
        'schema_migrations',
        'sessions',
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
      'identities_provider_subject',
      'identities_user',
      'sessions_user',
      'sessions_expiry',
      'workspaces_instance',
      'workspaces_credential',
      'workspaces_page',
      'grants_credential',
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

  it('step 3 keeps every row of a version 2 database, with foreign keys enforced', async () => {
    const d = openSqliteDriver(':memory:');
    await d.run({
      sql: 'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY NOT NULL, applied_at INTEGER NOT NULL)',
    });
    for (const m of MIGRATIONS.filter((x) => x.version <= 2)) {
      await d.batch([
        ...m.statements.map((sql) => ({ sql })),
        { sql: 'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', params: [m.version, 0] },
      ]);
    }
    const sealed = JSON.stringify({ v: 1, kv: 1, dk: 'd', iv: 'i', ct: 'c' });
    for (const sql of [
      `INSERT INTO users (id, name, email, role, created_at) VALUES ('usr_a', 'Ada', 'ada@example.com', 'owner', 1), ('usr_b', 'Bo', 'bo@example.com', 'member', 2)`,
      `INSERT INTO instances (id, name, api_base, created_at) VALUES ('ins_a', 'harbor', 'https://harbor-lane.example.com/api', 1)`,
      `INSERT INTO credentials (id, instance_id, name, role, auth_kind, sealed, kv, hint, created_at) VALUES ('crd_a', 'ins_a', 'ops', 'operator', 'bearer', '${sealed}', 1, '1234', 1)`,
      `INSERT INTO workspaces (id, slug, name, mode, instance_id, credential_id, role, groups, customer_data, accounting, locale, created_at) VALUES
         ('wsp_a', 'stored-one', 'Stored', 'stored', 'ins_a', 'crd_a', 'operator', '["orders"]', 1, 0, 'en-GB', 10),
         ('wsp_b', 'open-one', 'Open', 'pass-through', 'ins_a', NULL, 'seller', '["catalog"]', 0, 0, NULL, 11)`,
      `INSERT INTO grants (id, workspace_id, user_id, groups, customer_data, accounting, shop_ids, created_at) VALUES
         ('grt_a', 'wsp_a', 'usr_b', '["orders"]', 0, 0, '[1,2]', 12), ('grt_b', 'wsp_b', 'usr_b', '["catalog"]', 0, 0, NULL, 13)`,
      `INSERT INTO tokens (id, kind, user_id, workspace_id, name, hash, created_at) VALUES ('tkn_a', 'device', 'usr_b', 'wsp_a', 'laptop', '${'a'.repeat(64)}', 14)`,
    ])
      await d.run({ sql });
    const before = {
      workspaces: await d.all({ sql: 'SELECT * FROM workspaces ORDER BY id' }),
      grants: await d.all({ sql: 'SELECT * FROM grants ORDER BY id' }),
      tokens: await d.all({ sql: 'SELECT * FROM tokens ORDER BY id' }),
    };
    const s = createSqlStorage(d);
    expect(await s.migrate()).toEqual({ from: 2, to: SCHEMA_VERSION });
    // step 5 added the write switches (all off) to workspaces, grants and tokens
    const wsAfter = await d.all({ sql: 'SELECT * FROM workspaces ORDER BY id ASC' });
    expect(
      wsAfter.map((w) => ({
        ...w,
        writes: undefined,
        writes_experimental: undefined,
        approval_policy: undefined,
        quotas: undefined,
      })),
    ).toEqual(
      before.workspaces.map((w) => ({
        ...w,
        writes: undefined,
        writes_experimental: undefined,
        approval_policy: undefined,
        quotas: undefined,
      })),
    );
    // step 6 added the quota settings, none set
    expect(wsAfter.map((w) => w['quotas'])).toEqual([null, null]);
    expect(wsAfter.map((w) => [w['writes'], w['writes_experimental'], w['approval_policy']])).toEqual([
      [0, 0, 'panel'],
      [0, 0, 'panel'],
    ]);
    // grants gained a column (credential_id, NULL): the old columns are unchanged.
    // (a different text from the one read before: the driver caches prepared statements by SQL text)
    const grants = await d.all({ sql: 'SELECT * FROM grants ORDER BY id ASC' });
    expect(
      grants.map((g) => ({ ...g, credential_id: undefined, writes: undefined, quotas: undefined })),
    ).toEqual(
      before.grants.map((g) => ({ ...g, credential_id: undefined, writes: undefined, quotas: undefined })),
    );
    expect(grants.map((g) => g['credential_id'])).toEqual([null, null]);
    // tokens gained a column in step 4 (oauth_client_id, NULL): the old columns are unchanged.
    const tokens = await d.all({ sql: 'SELECT * FROM tokens ORDER BY id ASC' });
    expect(tokens.map((t) => ({ ...t, oauth_client_id: undefined, writes: undefined }))).toEqual(
      before.tokens.map((t) => ({ ...t, oauth_client_id: undefined, writes: undefined })),
    );
    expect(tokens.map((t) => t['oauth_client_id'])).toEqual([null]);
    expect(await d.all({ sql: 'PRAGMA foreign_key_check' })).toEqual([]);
    // The references still point at the rebuilt table: a grant cannot name a workspace that does not exist,
    // and a workspace in use cannot be deleted.
    await expect(
      d.run({
        sql: `INSERT INTO grants (id, workspace_id, user_id, groups, customer_data, accounting, created_at) VALUES ('grt_x', 'wsp_none', 'usr_b', '[]', 0, 0, 1)`,
      }),
    ).rejects.toThrow(/FOREIGN KEY/);
    await expect(d.run({ sql: `DELETE FROM workspaces WHERE id = 'wsp_a'` })).rejects.toThrow(/FOREIGN KEY/);
    // personal mode is accepted, and only without a credential
    await d.run({
      sql: `INSERT INTO workspaces (id, slug, name, mode, instance_id, role, groups, customer_data, accounting, created_at) VALUES ('wsp_p', 'mine', 'Mine', 'personal', 'ins_a', 'seller', '[]', 0, 0, 20)`,
    });
    await expect(
      d.run({
        sql: `INSERT INTO workspaces (id, slug, name, mode, instance_id, credential_id, role, groups, customer_data, accounting, created_at) VALUES ('wsp_q', 'mine2', 'Mine', 'personal', 'ins_a', 'crd_a', 'seller', '[]', 0, 0, 20)`,
      }),
    ).rejects.toThrow(/CHECK/);
    await expect(
      d.run({
        sql: `INSERT INTO workspaces (id, slug, name, mode, instance_id, role, groups, customer_data, accounting, created_at) VALUES ('wsp_r', 'st', 'S', 'stored', 'ins_a', 'seller', '[]', 0, 0, 20)`,
      }),
    ).rejects.toThrow(/CHECK/);
    await s.close();
  });
});
