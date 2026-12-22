// SPDX-License-Identifier: Apache-2.0
// Migration 6 (ADR-0028) on a version 5 database that holds data, and what an export carries of quotas.

import {
  createSqlStorage,
  exportDatabase,
  MIGRATIONS,
  parseBundle,
  renderImportSql,
  SCHEMA_VERSION,
  sqlStatements,
} from '@mirakl-bridge/storage';
import { describe, expect, it } from 'vitest';
import { openSqliteDriver } from '../src/index.ts';

const T0 = 1_700_000_000_000;

describe('quotas: migration 6 and export', () => {
  it('upgrades a version 5 database with no quota set on any row', async () => {
    const d = openSqliteDriver(':memory:');
    await d.run({
      sql: 'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY NOT NULL, applied_at INTEGER NOT NULL)',
    });
    for (const m of MIGRATIONS.filter((x) => x.version <= 5))
      await d.batch([
        ...m.statements.map((sql) => ({ sql })),
        { sql: 'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', params: [m.version, 0] },
      ]);
    for (const sql of [
      `INSERT INTO users (id, name, email, role, created_at) VALUES ('usr_a', 'Ada', 'ada@example.com', 'member', 1)`,
      `INSERT INTO instances (id, name, api_base, created_at) VALUES ('ins_a', 'harbor', 'https://harbor-lane.example.com/api', 1)`,
      `INSERT INTO workspaces (id, slug, name, mode, instance_id, role, groups, customer_data, accounting, created_at) VALUES ('wsp_a', 'open-one', 'Open', 'pass-through', 'ins_a', 'seller', '["catalog"]', 0, 0, 2)`,
      `INSERT INTO grants (id, workspace_id, user_id, groups, customer_data, accounting, created_at) VALUES ('grt_a', 'wsp_a', 'usr_a', '["catalog"]', 0, 0, 3)`,
    ])
      await d.run({ sql });
    const s = createSqlStorage(d);
    expect(await s.migrate()).toEqual({ from: 5, to: SCHEMA_VERSION });
    expect((await s.workspaces.get('wsp_a'))?.quotas).toBeUndefined();
    expect((await s.grants.get('grt_a'))?.quotas).toBeUndefined();
    expect(await d.all({ sql: 'PRAGMA foreign_key_check' })).toEqual([]);
  });

  it('exports and imports the settings, never the counters', async () => {
    const src = openSqliteDriver(':memory:');
    const s = createSqlStorage(src);
    await s.migrate();
    const u = await s.users.create({ name: 'Ada', email: 'ada@example.com', role: 'member' }, T0);
    const inst = await s.instances.create({ name: 'harbor', apiBase: 'https://harbor.example.test/api' }, T0);
    const ws = await s.workspaces.create(
      {
        slug: 'open-one',
        name: 'Open',
        mode: 'pass-through',
        instanceId: inst.id,
        role: 'seller',
        groups: ['core'],
        customerData: false,
        accounting: false,
        quotas: { callsPerDay: 10 },
      },
      T0,
    );
    const grant = await s.grants.create(
      {
        workspaceId: ws.id,
        userId: u.id,
        groups: ['core'],
        customerData: false,
        accounting: false,
        quotas: { callsPerDay: 'unlimited', upstreamPerMonth: 40 },
      },
      T0,
    );
    await s.quotas.charge(grant.id, { callsPerDay: 10 }, 1, T0);
    const bundle = await exportDatabase(src, { now: Date.now() });
    expect(JSON.stringify(bundle)).not.toContain('quota_usage');

    const target = openSqliteDriver(':memory:');
    const t = createSqlStorage(target);
    await t.migrate();
    for (const sql of sqlStatements(
      renderImportSql(parseBundle(JSON.stringify(bundle)), { now: Date.now() }),
    ))
      await target.run({ sql });
    expect((await t.workspaces.get(ws.id))?.quotas).toEqual({ callsPerDay: 10 });
    expect((await t.grants.get(grant.id))?.quotas).toEqual(grant.quotas);
    expect((await t.quotas.usage([grant.id], T0)).size).toBe(0);
  });
});
