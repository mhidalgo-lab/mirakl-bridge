// SPDX-License-Identifier: Apache-2.0
// `admin init --remote` (the one-time setup code on stdin) and `admin key status`, against a running server.
import { hashToken } from '@mirakl-bridge/auth';
import { createLogger } from '@mirakl-bridge/core';
import { openSqliteStorage } from '@mirakl-bridge/storage-sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ServeHandle, startServe } from '../src/serve/index.ts';
import { cli, freePort, type Scratch, scratch } from './cli-helpers.ts';

const CODE = 'Qm9vdHN0cmFwLWNvZGUtZm9yLXRlc3RzLW9ubHktMDE';
let s: Scratch;
let server: ServeHandle;

beforeAll(async () => {
  s = scratch();
  const storage = openSqliteStorage(s.env['MB_DATABASE'] as string);
  await storage.migrate();
  await storage.bootstrap.issue(await hashToken(CODE), Date.now() + 3_600_000);
  await storage.close();
  const port = await freePort();
  server = await startServe(
    { ...s.env, MB_PUBLIC_URL: `http://127.0.0.1:${port}`, MB_LISTEN: `127.0.0.1:${port}` },
    { logger: createLogger({ level: 'error' }) },
  );
});
afterAll(async () => {
  await server.close();
  s.cleanup();
});

describe('admin init --remote', () => {
  it('creates the first owner from the code on stdin, once, and the token manages the server', async () => {
    const env = { PATH: s.env['PATH'] as string, MB_ADMIN_URL: server.publicUrl };
    const bad = await cli(
      ['admin', 'init', '--remote', '--name', 'Ada', '--email', 'ada@harbor-lane.example'],
      env,
      'not-the-code\n',
    );
    expect(bad.code).toBe(1);
    const ok = await cli(
      ['admin', 'init', '--remote', '--name', 'Ada', '--email', 'ada@harbor-lane.example', '--token-only'],
      env,
      `${CODE}\n`,
    );
    expect(ok.code).toBe(0);
    const token = ok.out.trim();
    expect(token).toMatch(/^mba_/);
    expect(ok.err).not.toContain(CODE);
    const again = await cli(
      ['admin', 'init', '--remote', '--name', 'Eve', '--email', 'eve@harbor-lane.example'],
      env,
      `${CODE}\n`,
    );
    expect(again.code).toBe(1);
    const status = await cli(['admin', 'key', 'status'], { ...env, MB_ADMIN_TOKEN: token });
    expect(status.code).toBe(0);
    expect(status.out).toMatch(/Master key: v1/);
    expect(status.out).toMatch(/nothing recorded/);
  });

  it('refuses a code given as an argument', async () => {
    const r = await cli(
      ['admin', 'init', '--remote', '--name', 'A', '--email', 'a@b.example', '--code', CODE],
      { PATH: '', MB_ADMIN_URL: server.publicUrl },
      '',
    );
    expect(r.code).toBe(2);
  });
});
