// SPDX-License-Identifier: Apache-2.0
// Migration 7 (ADR-0030) on a version 6 database, and that an export never carries task records.

import {
  createSqlStorage,
  exportDatabase,
  MIGRATIONS,
  renderImportSql,
  SCHEMA_VERSION,
} from '@mirakl-bridge/storage';
import { describe, expect, it } from 'vitest';
import { openSqliteDriver } from '../src/index.ts';

const T0 = 1_700_000_000_000;

describe('tasks: migration 7 and export', () => {
  it('upgrades a version 6 database, and exports no task', async () => {
    const d = openSqliteDriver(':memory:');
    await d.run({
      sql: 'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY NOT NULL, applied_at INTEGER NOT NULL)',
    });
    for (const m of MIGRATIONS.filter((x) => x.version <= 6))
      await d.batch([
        ...m.statements.map((sql) => ({ sql })),
        { sql: 'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', params: [m.version, 0] },
      ]);
    const s = createSqlStorage(d);
    expect(await s.migrate()).toEqual({ from: 6, to: SCHEMA_VERSION });
    expect(
      await s.tasks.create(
        {
          id: '00000000-0000-4000-8000-000000000001',
          userId: 'usr_a',
          tokenId: 'tkn_a',
          workspaceId: 'wsp_a',
          grantId: 'grt_a',
          scope: 'scope-marker',
          tool: 'list_offers',
          statusMessage: 'Started.',
          expiresAt: T0 + 1000,
          leaseExpiresAt: T0 + 1000,
        },
        T0,
        { running: 1, stored: 1 },
        { at: T0, kind: 'tool', action: 'tasks.create.list_offers', outcome: 'ok' },
      ),
    ).toBe('created');
    const bundle = await exportDatabase(d, { now: Date.now() });
    expect(Object.keys(bundle.tables)).not.toContain('tasks');
    const text = JSON.stringify(bundle) + renderImportSql(bundle, { now: Date.now() });
    expect(text).not.toContain('scope-marker');
  });
});
