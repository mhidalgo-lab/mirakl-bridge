// SPDX-License-Identifier: Apache-2.0
// `admin export` and `admin import-sql` (P3-10): a real SQLite source, secrets re-wrapped under another master key, the
// SQL applied to a second database (the same dialect D1 speaks), and a tool call served from it. Plus the refusals.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateMasterKey } from '@mirakl-bridge/auth';
import { createLogger } from '@mirakl-bridge/core';
import { sqlStatements } from '@mirakl-bridge/storage';
import { openSqliteDriver } from '@mirakl-bridge/storage-sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { startServe } from '../src/serve/index.ts';
import { cli, freePort, OPERATOR_KEY, type Scratch, scratch, seed } from './cli-helpers.ts';
import { type FakeHttpServer, serveFake } from './fake-server.ts';

let upstream: FakeHttpServer;
let source: Scratch;
let work: string;
let deviceToken = '';
const TARGET_KEY = generateMasterKey(1); // same version number as the source on purpose: the keys differ

beforeAll(async () => {
  upstream = await serveFake(new FakeMirakl());
  source = scratch(upstream.endpoint);
  await seed(source.env);
  const t = await cli(
    [
      'admin',
      'token',
      'create',
      '--user',
      'grace@harbor-lane.example',
      '--workspace',
      'harbor',
      '--name',
      'laptop',
      '--token-only',
    ],
    source.env,
  );
  deviceToken = t.out.trim();
  work = mkdtempSync(join(tmpdir(), 'mb-migrate-'));
});
afterAll(async () => {
  await upstream.close();
  source.cleanup();
  rmSync(work, { recursive: true, force: true });
});

const mode = (p: string): number => statSync(p).mode & 0o777;

describe('admin export and import-sql', () => {
  it('round-trips a serve database to a second database under another master key and serves a tool call', async () => {
    const exportFile = join(work, 'export.json');
    const exp = await cli(['admin', 'export', '--out', exportFile], source.env);
    expect(exp.code).toBe(0);
    expect(exp.out).toMatch(/Exported .*1 credentials/);
    if (process.platform !== 'win32') expect(mode(exportFile)).toBe(0o600);
    const bundleText = readFileSync(exportFile, 'utf8');
    expect(bundleText).not.toContain(OPERATOR_KEY);
    expect(exp.out + exp.err).not.toContain(OPERATOR_KEY);

    const sqlFile = join(work, 'import.sql');
    const imp = await cli(['admin', 'import-sql', '--in', exportFile, '--out', sqlFile], {
      PATH: source.env['PATH'] as string,
      MB_MASTER_KEY: source.masterKey,
      MB_TARGET_MASTER_KEY: TARGET_KEY,
    });
    expect(imp.err + imp.out).not.toContain(TARGET_KEY);
    expect(imp.code).toBe(0);
    if (process.platform !== 'win32') expect(mode(sqlFile)).toBe(0o600);
    const sql = readFileSync(sqlFile, 'utf8');
    for (const secret of [
      OPERATOR_KEY,
      source.masterKey,
      TARGET_KEY,
      deviceToken,
      source.masterKey.slice(3),
      TARGET_KEY.slice(3),
    ])
      expect(sql).not.toContain(secret);

    // the target: an empty database of the same schema (what the Worker's D1 is after its first boot)
    const target = scratch(upstream.endpoint, { MB_MASTER_KEY: TARGET_KEY });
    try {
      await cli(['admin', 'user', 'list'], { ...target.env }).catch(() => undefined); // migrates the empty database
      const driver = openSqliteDriver(target.env['MB_DATABASE'] as string);
      await driver.batch(sqlStatements(sql).map((s) => ({ sql: s })));
      await driver.close();
      const port = await freePort();
      const server = await startServe(
        { ...target.env, MB_PUBLIC_URL: `http://127.0.0.1:${port}`, MB_LISTEN: `127.0.0.1:${port}` },
        { logger: createLogger({ level: 'error' }) },
      );
      try {
        const res = await fetch(`${server.publicUrl}/w/harbor/mcp`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${deviceToken}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'search_orders', arguments: { limit: 2 } },
          }),
        });
        expect(res.status).toBe(200);
        const text = await res.text();
        const msg = JSON.parse(text.startsWith('{') ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? '{}'));
        expect(msg.result?.isError).not.toBe(true);
        // the guard refuses a second import into the same (now non-empty) database
        const again = openSqliteDriver(target.env['MB_DATABASE'] as string);
        await expect(again.batch(sqlStatements(sql).map((s) => ({ sql: s })))).rejects.toThrow(
          /target_is_empty/,
        );
        await again.close();
      } finally {
        await server.close();
      }
    } finally {
      target.cleanup();
    }
  });

  it('refuses to overwrite an export, and an export of a database that is not there', async () => {
    const f = join(work, 'dup.json');
    expect((await cli(['admin', 'export', '--out', f], source.env)).code).toBe(0);
    const again = await cli(['admin', 'export', '--out', f], source.env);
    expect(again.code).not.toBe(0);
    expect(again.err).toMatch(/already exists/);
    const none = await cli(['admin', 'export', '--out', join(work, 'x.json')], {
      ...source.env,
      MB_DATABASE: join(work, 'missing.db'),
    });
    expect(none.code).not.toBe(0);
  });

  it('refuses a stale export, by age and by schema version, and an unreadable secret', async () => {
    const f = join(work, 'old.json');
    expect((await cli(['admin', 'export', '--out', f], source.env)).code).toBe(0);
    const env = {
      PATH: source.env['PATH'] as string,
      MB_MASTER_KEY: source.masterKey,
      MB_TARGET_MASTER_KEY: TARGET_KEY,
    };
    // age: the file says it was made two days ago
    const bundle = JSON.parse(readFileSync(f, 'utf8'));
    writeFileSync(
      join(work, 'aged.json'),
      JSON.stringify({ ...bundle, createdAt: Date.now() - 48 * 3_600_000 }),
    );
    const aged = await cli(
      ['admin', 'import-sql', '--in', join(work, 'aged.json'), '--out', join(work, 'aged.sql')],
      env,
    );
    expect(aged.code).not.toBe(0);
    expect(aged.err).toMatch(/hours old/);
    // schema: an export of another schema version
    writeFileSync(join(work, 'schema.json'), JSON.stringify({ ...bundle, schemaVersion: 1 }));
    const schema = await cli(
      ['admin', 'import-sql', '--in', join(work, 'schema.json'), '--out', join(work, 'schema.sql')],
      env,
    );
    expect(schema.code).not.toBe(0);
    expect(schema.err).toMatch(/schema version 1/);
    // a wrong source key: reported by credential, nothing written
    const wrong = await cli(['admin', 'import-sql', '--in', f, '--out', join(work, 'wrong.sql')], {
      ...env,
      MB_MASTER_KEY: generateMasterKey(1),
    });
    expect(wrong.code).not.toBe(0);
    expect(wrong.err).toMatch(/could not be re-wrapped.*operator/);
    expect(() => statSync(join(work, 'wrong.sql'))).toThrow();
    // not an export at all
    writeFileSync(join(work, 'junk.json'), '{"hello":1}');
    expect(
      (
        await cli(
          ['admin', 'import-sql', '--in', join(work, 'junk.json'), '--out', join(work, 'junk.sql')],
          env,
        )
      ).code,
    ).not.toBe(0);
  });

  it('refuses an export of a database that was used while it was exported', async () => {
    // exportDatabase compares a fingerprint before and after; here a writer wedges in through the driver hook
    const { exportDatabase } = await import('@mirakl-bridge/storage');
    const driver = openSqliteDriver(source.env['MB_DATABASE'] as string);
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
    await driver.close();
  });
});
