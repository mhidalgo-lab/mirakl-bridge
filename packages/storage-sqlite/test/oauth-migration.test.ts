// SPDX-License-Identifier: Apache-2.0
// Migration 4 (ADR-0023) on a version 3 database that holds data, and the export bundle's handling of OAuth rows.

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

const hex = (n: number): string => n.toString(16).padStart(64, '0');
const T0 = 1_700_000_000_000;

describe('OAuth storage and migration 4 on SQLite', () => {
  it('upgrades a version 3 database with data and keeps every row and reference', async () => {
    const d = openSqliteDriver(':memory:');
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
      `INSERT INTO users (id, name, email, role, created_at) VALUES ('usr_a', 'Ada', 'ada@harbor.test', 'member', 1)`,
      `INSERT INTO instances (id, name, api_base, created_at) VALUES ('ins_a', 'harbor', 'https://harbor.example.test/api', 1)`,
      `INSERT INTO workspaces (id, slug, name, mode, instance_id, credential_id, role, groups, customer_data, accounting, locale, created_at) VALUES ('wsp_a', 'harbor-ops', 'Ops', 'pass-through', 'ins_a', NULL, 'operator', '["orders"]', 0, 0, NULL, 2)`,
      `INSERT INTO grants (id, workspace_id, user_id, groups, customer_data, accounting, shop_ids, created_at) VALUES ('grt_a', 'wsp_a', 'usr_a', '["orders"]', 0, 0, NULL, 3)`,
      `INSERT INTO tokens (id, kind, user_id, workspace_id, name, hash, created_at) VALUES ('tkn_a', 'device', 'usr_a', 'wsp_a', 'laptop', '${hex(1)}', 4)`,
    ])
      await d.run({ sql });
    const s = createSqlStorage(d);
    expect(await s.migrate()).toEqual({ from: 3, to: SCHEMA_VERSION });
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(4);
    expect(await d.all({ sql: 'PRAGMA foreign_key_check' })).toEqual([]);
    const old = await s.tokens.get('tkn_a');
    expect(old).toMatchObject({ id: 'tkn_a', name: 'laptop', hash: hex(1) });
    expect(old?.oauthClientId).toBeUndefined();

    // OAuth works on the upgraded database, next to the old device token.
    const client = await s.oauth.clients.upsertCimd(
      {
        clientId: 'https://client.example.test/meta.json',
        redirectUris: ['https://client.example.test/cb'],
        authMethod: 'none',
        fetchedAt: T0,
        staleAt: T0 + 1,
      },
      T0,
    );
    const { device } = await s.oauth.consent(
      {
        userId: 'usr_a',
        workspaceId: 'wsp_a',
        clientRowId: client.id,
        deviceName: 'Agent',
        deviceHash: hex(2),
        deviceExpiresAt: T0 + 1e9,
        maxLiveDevices: 10,
        code: {
          hash: hex(3),
          redirectUri: 'https://client.example.test/cb',
          resource: 'https://mcp.example.test/w/harbor-ops/mcp',
          codeChallenge: 'a'.repeat(43),
          expiresAt: T0 + 300_000,
        },
      },
      T0,
    );
    expect(device.oauthClientId).toBe(client.id);
    expect(await d.all({ sql: 'PRAGMA foreign_key_check' })).toEqual([]);
  });

  it('exports and imports clients and device rows, never codes or tokens', async () => {
    const src = openSqliteDriver(':memory:');
    const s = createSqlStorage(src);
    await s.migrate();
    const u = await s.users.create({ name: 'Ada', email: 'ada@harbor.test', role: 'member' }, T0);
    const inst = await s.instances.create({ name: 'harbor', apiBase: 'https://harbor.example.test/api' }, T0);
    const ws = await s.workspaces.create(
      {
        slug: 'harbor-ops',
        name: 'Ops',
        mode: 'pass-through',
        instanceId: inst.id,
        role: 'operator',
        groups: ['orders'],
        customerData: false,
        accounting: false,
      },
      T0,
    );
    await s.grants.create(
      { workspaceId: ws.id, userId: u.id, groups: ['orders'], customerData: false, accounting: false },
      T0,
    );
    const client = await s.oauth.clients.upsertCimd(
      {
        clientId: 'https://client.example.test/meta.json',
        name: 'Harbor Agent',
        redirectUris: ['https://client.example.test/cb'],
        authMethod: 'none',
        fetchedAt: T0,
        staleAt: T0 + 1,
      },
      T0,
    );
    const { device } = await s.oauth.consent(
      {
        userId: u.id,
        workspaceId: ws.id,
        clientRowId: client.id,
        deviceName: 'Harbor Agent',
        deviceHash: hex(2),
        deviceExpiresAt: T0 + 1e9,
        maxLiveDevices: 10,
        code: {
          hash: hex(3),
          redirectUri: 'https://client.example.test/cb',
          resource: 'https://mcp.example.test/w/harbor-ops/mcp',
          codeChallenge: 'a'.repeat(43),
          expiresAt: T0 + 300_000,
        },
      },
      T0,
    );
    await s.oauth.redeemCode(
      hex(3),
      client.id,
      {
        accessHash: hex(4),
        accessExpiresAt: T0 + 3_600_000,
        refreshHash: hex(5),
        refreshExpiresAt: T0 + 1e8,
      },
      T0,
    );

    const bundle = parseBundle(JSON.stringify(await exportDatabase(src, { now: Date.now() })));
    expect(Object.keys(bundle.tables)).not.toContain('oauth_codes');
    expect(Object.keys(bundle.tables)).not.toContain('oauth_tokens');
    expect(bundle.tables.oauth_clients.rows).toHaveLength(1);
    expect(JSON.stringify(bundle)).not.toContain(hex(3));
    expect(JSON.stringify(bundle)).not.toContain(hex(5));

    const dst = openSqliteDriver(':memory:');
    const t = createSqlStorage(dst);
    await t.migrate();
    const sql = renderImportSql(bundle, { now: Date.now() });
    for (const stmt of sqlStatements(sql)) await dst.run({ sql: stmt });
    // The consent above marked the client as used; the export carries that.
    expect(await t.oauth.clients.byClientId(client.clientId)).toEqual(await s.oauth.clients.get(client.id));
    expect(await t.tokens.get(device.id)).toEqual(device);
    // Codes and tokens did not travel: the code is gone, the client must consent again.
    expect(await t.oauth.getCode(hex(3))).toBeUndefined();
    expect(await t.oauth.getToken(hex(4))).toBeUndefined();
    expect(await t.oauth.access(hex(4), 'harbor-ops', T0 + 1)).toBeUndefined();

    // The target must be empty of OAuth clients too.
    const guarded = openSqliteDriver(':memory:');
    const g = createSqlStorage(guarded);
    await g.migrate();
    await g.oauth.clients.upsertCimd(
      {
        clientId: 'https://x.example.test/m',
        redirectUris: ['https://x.example.test/cb'],
        authMethod: 'none',
        fetchedAt: T0,
        staleAt: T0,
      },
      T0,
    );
    const stmts = sqlStatements(sql);
    await expect(
      (async () => {
        for (const stmt of stmts) await guarded.run({ sql: stmt });
      })(),
    ).rejects.toThrow();
  });
});
