// SPDX-License-Identifier: Apache-2.0
// The round trip of P3-10 under workerd: a "self-hosted" database (a second D1 database, which is SQLite like the file
// `serve` uses) is exported, its secrets re-wrapped under the Worker's master key, the SQL applied to the Worker's own
// D1 database, and a tool call is served from it. The CLI's SQLite round trip is in apps/cli/test/migrate.test.ts.
import { env } from 'cloudflare:workers';
import {
  credentialAad,
  generateMasterKey,
  hashToken,
  loadKeyring,
  newToken,
  rewrapBetween,
  seal,
} from '@mirakl-bridge/auth';
import {
  createSqlStorage,
  exportDatabase,
  newId,
  parseBundle,
  renderImportSql,
  type SealedSecret,
  type Storage,
  sqlStatements,
} from '@mirakl-bridge/storage';
import { openD1Driver, openD1Storage } from '@mirakl-bridge/storage-d1';
import { beforeEach, describe, expect, it } from 'vitest';
import { FAKE_OPERATOR_KEY, FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { bootRuntime } from '../src/boot.ts';
import type { WorkerEnv } from '../src/env.ts';
import { emptyD1 } from './d1-shim.ts';
import { ALL_GROUPS, mcpRequest, rpcResult, type SeededWorld } from './world.ts';

type Db = Parameters<typeof openD1Driver>[0];
const SRC = () => (env as unknown as { SRC: Db }).SRC;
const WORKER_KEY = (env as unknown as { MB_MASTER_KEY: string }).MB_MASTER_KEY;
const NOW = Date.now();

async function dropAll(db: Db): Promise<void> {
  const { results } = await db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
    )
    .all();
  const names = (results ?? []).map((r) => String(r['name']));
  if (names.length > 0)
    await db.batch([
      db.prepare('PRAGMA defer_foreign_keys = ON'),
      ...names.map((n) => db.prepare(`DROP TABLE IF EXISTS "${n}"`)),
    ]);
}

let source: Storage;
let sourceKey: string;
let deviceToken: string;
let slug: string;

beforeEach(async () => {
  await dropAll(SRC());
  source = createSqlStorage(openD1Driver(SRC()));
  await source.migrate();
  sourceKey = generateMasterKey(1);
  const keyring = await loadKeyring({ current: sourceKey });
  const instance = await source.instances.create(
    { name: 'harbor', apiBase: 'https://harbor-lane.mirakl.net/api' },
    NOW,
  );
  const credentialId = newId('crd');
  await source.credentials.create(
    {
      id: credentialId,
      instanceId: instance.id,
      name: 'ops',
      role: 'operator',
      authKind: 'bearer',
      sealed: await seal(
        keyring,
        FAKE_OPERATOR_KEY,
        credentialAad({ id: credentialId, instanceId: instance.id, role: 'operator' }),
      ),
      hint: '…',
    },
    NOW,
  );
  slug = 'harbor-lane';
  const workspace = await source.workspaces.create(
    {
      slug,
      name: slug,
      mode: 'stored',
      instanceId: instance.id,
      credentialId,
      role: 'operator',
      groups: ALL_GROUPS,
      customerData: false,
      accounting: false,
    },
    NOW,
  );
  const user = await source.users.create(
    { name: 'Dana Ñandú', email: 'dana@example.test', role: 'member' },
    NOW,
  );
  await source.grants.create(
    {
      workspaceId: workspace.id,
      userId: user.id,
      groups: ALL_GROUPS,
      customerData: false,
      accounting: false,
    },
    NOW,
  );
  deviceToken = newToken('device');
  await source.tokens.create(
    {
      kind: 'device',
      userId: user.id,
      workspaceId: workspace.id,
      name: 'laptop',
      hash: await hashToken(deviceToken),
      expiresAt: NOW + 86_400_000,
    },
    NOW,
  );
  await source.audit.append({
    at: NOW - 1000,
    kind: 'tool',
    action: 'search_orders',
    outcome: 'ok',
    userId: user.id,
    workspaceId: workspace.id,
  });
});

/** What `admin export` then `admin import-sql` do, with the Worker's key as the target. */
async function prepareSql(createdAt = NOW, now = NOW): Promise<string> {
  const driver = openD1Driver(SRC());
  const bundle = parseBundle(JSON.stringify(await exportDatabase(driver, { now: createdAt })));
  const from = await loadKeyring({ current: sourceKey });
  const to = await loadKeyring({ current: WORKER_KEY });
  const cols = bundle.tables.credentials.columns;
  const iSealed = cols.indexOf('sealed');
  const iKv = cols.indexOf('kv');
  const rows = [];
  for (const row of bundle.tables.credentials.rows) {
    const id = String(row[cols.indexOf('id')]);
    const aad = credentialAad({ id, instanceId: String(row[cols.indexOf('instance_id')]), role: 'operator' });
    const moved = await rewrapBetween(from, to, JSON.parse(String(row[iSealed])) as SealedSecret, aad);
    const next = [...row];
    next[iSealed] = JSON.stringify(moved);
    next[iKv] = moved.kv;
    rows.push(next);
  }
  return renderImportSql(
    { ...bundle, tables: { ...bundle.tables, credentials: { columns: cols, rows } } },
    { now },
  );
}

async function apply(sql: string): Promise<void> {
  await openD1Driver(await target()).batch(sqlStatements(sql).map((s) => ({ sql: s })));
}

async function freshTarget(): Promise<void> {
  const db = await emptyD1();
  await openD1Storage(db).migrate();
}

describe('self-hosted to Worker round trip', () => {
  it('moves the records, keeps the device token working and serves a tool call under the Worker key', async () => {
    const sql = await prepareSql();
    expect(sql).not.toContain(FAKE_OPERATOR_KEY);
    expect(sql).not.toContain(sourceKey);
    expect(sql).not.toContain(WORKER_KEY);
    expect(sql).not.toContain(deviceToken);
    await freshTarget();
    await apply(sql);

    const fake = new FakeMirakl();
    const runtime = await bootRuntime(env as unknown as WorkerEnv, { fetch: fake.fetch });
    const world = { token: deviceToken, slug } as SeededWorld;
    const res = await runtime.app.fetch(
      mcpRequest(world, { method: 'tools/call', params: { name: 'search_orders', arguments: { limit: 2 } } }),
    );
    expect(res.status).toBe(200);
    const msg = await rpcResult(res);
    expect((msg.result as { isError?: boolean }).isError).not.toBe(true);
    // the person's name survived the trip through hex literals
    const users = await runtime.storage.users.list();
    expect(users.items[0]?.name).toBe('Dana Ñandú');
    // the audit trail came along, and the credential is on the Worker's key
    expect(
      (await runtime.storage.audit.list({ limit: 50 })).items.some((a) => a.action === 'search_orders'),
    ).toBe(true);
    const creds = await runtime.storage.credentials.list();
    expect(creds.items[0]?.sealed.kv).toBe(1);
  });

  it('is atomic and refuses a target that already holds records', async () => {
    const sql = await prepareSql();
    await freshTarget();
    await apply(sql);
    await expect(apply(sql)).rejects.toThrow(/target_is_empty/);
    // the second attempt left nothing behind: still one user
    expect((await openD1Storage(await target()).users.list()).items).toHaveLength(1);
  });

  it("refuses a target whose schema is not the export's, and an export too old by the database's own clock", async () => {
    const stale = await prepareSql(Date.now() - 2 * 3_600_000, Date.now() - 3_600_000); // rendered an hour ago, valid for 24 h
    await freshTarget();
    await apply(stale); // still within 24 hours: fine
    // an export that is old when applied: render with a 1-hour limit, then wait it out by faking an old createdAt
    const driver = openD1Driver(SRC());
    const bundle = parseBundle(
      JSON.stringify(await exportDatabase(driver, { now: Date.now() - 50 * 3_600_000 })),
    );
    await expect(Promise.resolve().then(() => renderImportSql(bundle, { now: Date.now() }))).rejects.toThrow(
      /hours old/,
    );
    const lenient = renderImportSql(bundle, { now: Date.now() - 49 * 3_600_000 }); // rendered long ago, applied now
    await freshTarget();
    await expect(apply(lenient)).rejects.toThrow(/export_is_fresh/);
    // schema mismatch in the target
    const sql = await prepareSql();
    await freshTarget();
    const db = await target();
    await db.prepare('UPDATE schema_migrations SET version = version + 100').run();
    await expect(openD1Driver(db).batch(sqlStatements(sql).map((s) => ({ sql: s })))).rejects.toThrow(
      /schema_version_matches/,
    );
  });

  it('exports nothing from a source that is still in use', async () => {
    const driver = openD1Driver(SRC());
    let reads = 0;
    const racing = {
      ...driver,
      all: async (s: Parameters<typeof driver.all>[0]) => {
        const rows = await driver.all(s);
        if (++reads === 14)
          await driver.run({
            sql: "INSERT INTO audit (at, kind, action, outcome) VALUES (1, 'tool', 'x', 'ok')",
          });
        return rows;
      },
    };
    await expect(exportDatabase(racing, { now: Date.now() })).rejects.toThrow(/changed while/);
  });
});

async function target(): Promise<Db> {
  return (env as unknown as { DB: Db }).DB;
}
