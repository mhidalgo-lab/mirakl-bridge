// SPDX-License-Identifier: Apache-2.0
// `admin oauth ...` against the local database (ADR-0023, P5-07): the same admin API routes as the panel.
import { openSqliteStorage } from '@mirakl-bridge/storage-sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { cli, type Scratch, scratch, seed } from './cli-helpers.ts';
import { type FakeHttpServer, serveFake } from './fake-server.ts';

let upstream: FakeHttpServer;
let s: Scratch;
beforeAll(async () => {
  upstream = await serveFake(new FakeMirakl());
  s = scratch(upstream.endpoint);
  await seed(s.env);
});
afterAll(async () => {
  s.cleanup();
  await upstream.close();
});

describe('admin oauth', () => {
  it('lists, disables, enables and switches DCR, never showing a secret hash', async () => {
    const storage = openSqliteStorage(s.env['MB_DATABASE'] as string);
    const now = Date.now();
    const client = await storage.oauth.clients.registerDcr(
      {
        clientId: 'dcr_harborcli',
        name: 'Pier Helper',
        redirectUris: ['http://127.0.0.1:8123/cb'],
        authMethod: 'client_secret_basic',
        secretHash: 'cd'.repeat(32),
      },
      now,
      { maxClients: 10 },
    );
    await storage.close();

    const list = await cli(['admin', 'oauth', 'clients', '--json'], s.env);
    expect(list.code).toBe(0);
    expect(list.json().items[0]).toMatchObject({ id: client.id, kind: 'dcr', liveDevices: 0 });
    expect(list.out).not.toContain('cd'.repeat(32));
    expect((await cli(['admin', 'oauth', 'clients'], s.env)).out).toContain('Pier Helper');

    const off = await cli(['admin', 'oauth', 'disable', client.id, '--json'], s.env);
    expect(off.code).toBe(0);
    expect(off.json().disabledAt).toBeTypeOf('number');
    expect((await cli(['admin', 'oauth', 'disable', client.id], s.env)).code).not.toBe(0);
    const on = await cli(['admin', 'oauth', 'enable', client.id, '--json'], s.env);
    expect(on.json().disabledAt).toBeUndefined();
    expect((await cli(['admin', 'oauth', 'enable', 'nope'], s.env)).code).toBe(2);

    expect((await cli(['admin', 'oauth', 'dcr'], s.env)).out).toMatch(/DCR\): off/);
    expect((await cli(['admin', 'oauth', 'dcr', 'on'], s.env)).out).toMatch(/DCR\): on/);
    expect((await cli(['admin', 'oauth', 'dcr', 'off', '--json'], s.env)).json().dcr).toBe(false);
    expect((await cli(['admin', 'oauth', 'dcr', 'maybe'], s.env)).code).toBe(2);
    expect((await cli(['admin', 'help'], s.env)).out).toMatch(/oauth disable <client-id>/);
  });
});

describe('admin session end-all', () => {
  it('needs a confirmation, then ends every session and says what keeps working', async () => {
    const no = await cli(['admin', 'session', 'end-all'], s.env);
    expect(no.code).toBe(2);
    const done = await cli(['admin', 'session', 'end-all', '--yes'], s.env);
    expect(done.code).toBe(0);
    expect(done.out).toMatch(/Ended 0 session\(s\)\. Device tokens and connected apps keep working/);
    const json = await cli(['admin', 'session', 'end-all', '--yes', '--json'], s.env);
    expect(json.json()).toEqual({ ended: 0 });
  });
});
