// SPDX-License-Identifier: Apache-2.0
// Migration 3 (ADR-0022) on D1 under workerd, where foreign keys are enforced: a version 2 database keeps every row
// while `workspaces` is rebuilt under the `grants` that reference it.
import { createSqlStorage, MIGRATIONS, SCHEMA_VERSION } from '@mirakl-bridge/storage';
import { openD1Driver } from '@mirakl-bridge/storage-d1';
import { describe, expect, it } from 'vitest';
import { emptyD1 } from './d1-shim.ts';

describe('migration 3 on D1', () => {
  it('keeps the rows of a version 2 database, keeps the references and accepts personal workspaces', async () => {
    const d = openD1Driver(await emptyD1());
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
      `INSERT INTO workspaces (id, slug, name, mode, instance_id, credential_id, role, groups, customer_data, accounting, locale, created_at) VALUES ('wsp_a', 'stored-one', 'Stored', 'stored', 'ins_a', 'crd_a', 'operator', '["orders"]', 1, 0, 'en-GB', 10), ('wsp_b', 'open-one', 'Open', 'pass-through', 'ins_a', NULL, 'seller', '["catalog"]', 0, 0, NULL, 11)`,
      `INSERT INTO grants (id, workspace_id, user_id, groups, customer_data, accounting, shop_ids, created_at) VALUES ('grt_a', 'wsp_a', 'usr_b', '["orders"]', 0, 0, '[1,2]', 12), ('grt_b', 'wsp_b', 'usr_b', '["catalog"]', 0, 0, NULL, 13)`,
      `INSERT INTO tokens (id, kind, user_id, workspace_id, name, hash, created_at) VALUES ('tkn_a', 'device', 'usr_b', 'wsp_a', 'laptop', '${'a'.repeat(64)}', 14)`,
    ])
      await d.run({ sql });
    const before = await d.all({ sql: 'SELECT * FROM workspaces ORDER BY id' });

    const s = createSqlStorage(d);
    expect(await s.migrate()).toEqual({ from: 2, to: SCHEMA_VERSION });

    // Step 5 added the write switches, all off: the other columns are what they were.
    const after = await d.all({ sql: 'SELECT * FROM workspaces ORDER BY id ASC' });
    const strip = (r: Record<string, unknown>) => {
      const { writes, writes_experimental, approval_policy, quotas, ...rest } = r;
      return rest;
    };
    expect(after.map(strip)).toEqual(before.map(strip));
    expect(after.map((r) => [r['writes'], r['writes_experimental'], r['approval_policy']])).toEqual([
      [0, 0, 'panel'],
      [0, 0, 'panel'],
    ]);
    // Step 6 added the quotas, unset.
    expect(after.map((r) => r['quotas'])).toEqual([null, null]);
    const grants = await s.grants.list({ limit: 10 });
    expect(grants.items.map((g) => [g.id, g.workspaceId, g.userId, g.shopIds, g.credentialId])).toEqual([
      ['grt_a', 'wsp_a', 'usr_b', [1, 2], undefined],
      ['grt_b', 'wsp_b', 'usr_b', undefined, undefined],
    ]);
    expect((await s.tokens.get('tkn_a'))?.workspaceId).toBe('wsp_a');
    expect(await d.all({ sql: 'PRAGMA foreign_key_check' })).toEqual([]);
    expect((await s.workspaces.bySlug('stored-one'))?.credentialId).toBe('crd_a');

    // References still enforced against the rebuilt table.
    await expect(
      s.grants.create(
        { workspaceId: 'wsp_none', userId: 'usr_b', groups: [], customerData: false, accounting: false },
        3,
      ),
    ).rejects.toMatchObject({ code: 'not-found' });
    await expect(s.workspaces.delete('wsp_a', 5)).resolves.toBeUndefined(); // revokes and deletes its grants first
    expect(await s.grants.get('grt_a')).toBeUndefined();

    // 'personal' is accepted without a credential, and refused with one.
    const personal = await s.workspaces.create(
      {
        slug: 'mine',
        name: 'Mine',
        mode: 'personal',
        instanceId: 'ins_a',
        role: 'seller',
        groups: [],
        customerData: false,
        accounting: false,
      },
      20,
    );
    expect(personal.mode).toBe('personal');
    await expect(
      s.workspaces.create(
        {
          slug: 'mine2',
          name: 'Mine',
          mode: 'personal',
          instanceId: 'ins_a',
          credentialId: 'crd_a',
          role: 'seller',
          groups: [],
          customerData: false,
          accounting: false,
        },
        20,
      ),
    ).rejects.toMatchObject({ code: 'invalid' });
  });
});
