// SPDX-License-Identifier: Apache-2.0
// Migration 4 (ADR-0023) on D1 under workerd, where foreign keys are enforced: a version 3 database keeps its rows and
// gains the OAuth tables and `tokens.oauth_client_id`.
import { createSqlStorage, MIGRATIONS, SCHEMA_VERSION } from '@mirakl-bridge/storage';
import { openD1Driver } from '@mirakl-bridge/storage-d1';
import { describe, expect, it } from 'vitest';
import { emptyD1 } from './d1-shim.ts';

const hex = (n: number): string => n.toString(16).padStart(64, '0');

describe('migration 4 on D1', () => {
  it('keeps the rows of a version 3 database and accepts OAuth devices', async () => {
    const d = openD1Driver(await emptyD1());
    await d.run({
      sql: 'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY NOT NULL, applied_at INTEGER NOT NULL)',
    });
    for (const m of MIGRATIONS.filter((x) => x.version <= 3)) {
      await d.batch([
        ...m.statements.map((sql) => ({ sql })),
        { sql: 'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', params: [m.version, 0] },
      ]);
    }
    for (const sql of [
      `INSERT INTO users (id, name, email, role, created_at) VALUES ('usr_a', 'Ada', 'ada@example.com', 'member', 1)`,
      `INSERT INTO instances (id, name, api_base, created_at) VALUES ('ins_a', 'harbor', 'https://harbor-lane.example.com/api', 1)`,
      `INSERT INTO workspaces (id, slug, name, mode, instance_id, credential_id, role, groups, customer_data, accounting, locale, created_at) VALUES ('wsp_a', 'open-one', 'Open', 'pass-through', 'ins_a', NULL, 'seller', '["catalog"]', 0, 0, NULL, 11)`,
      `INSERT INTO grants (id, workspace_id, user_id, groups, customer_data, accounting, shop_ids, created_at) VALUES ('grt_a', 'wsp_a', 'usr_a', '["catalog"]', 0, 0, NULL, 13)`,
      `INSERT INTO tokens (id, kind, user_id, workspace_id, name, hash, created_at) VALUES ('tkn_a', 'device', 'usr_a', 'wsp_a', 'laptop', '${hex(1)}', 14)`,
    ])
      await d.run({ sql });

    const s = createSqlStorage(d);
    expect(await s.migrate()).toEqual({ from: 3, to: SCHEMA_VERSION });
    expect(await d.all({ sql: 'PRAGMA foreign_key_check' })).toEqual([]);
    expect((await s.tokens.get('tkn_a'))?.workspaceId).toBe('wsp_a');

    const client = await s.oauth.clients.upsertCimd(
      {
        clientId: 'https://client.example.test/meta.json',
        redirectUris: ['https://client.example.test/cb'],
        authMethod: 'none',
        fetchedAt: 1,
        staleAt: 2,
      },
      1,
    );
    const { device } = await s.oauth.consent(
      {
        userId: 'usr_a',
        workspaceId: 'wsp_a',
        clientRowId: client.id,
        deviceName: 'Agent',
        deviceHash: hex(2),
        deviceExpiresAt: 1e12,
        maxLiveDevices: 10,
        code: {
          hash: hex(3),
          redirectUri: 'https://client.example.test/cb',
          resource: 'https://mcp.example.test/w/open-one/mcp',
          codeChallenge: 'a'.repeat(43),
          expiresAt: 1e9,
        },
      },
      2,
    );
    expect(device.oauthClientId).toBe(client.id);
    expect(await d.all({ sql: 'PRAGMA foreign_key_check' })).toEqual([]);
  });
});
