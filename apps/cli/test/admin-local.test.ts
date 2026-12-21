// SPDX-License-Identifier: Apache-2.0
// `admin` against the local database, end to end: the real admin API runs in process, so these tests also show that
// validation, owner rules, probing, the URL policy and audit are the API's.
import { generateMasterKey, hashToken } from '@mirakl-bridge/auth';
import { openSqliteStorage } from '@mirakl-bridge/storage-sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { cli, INSTANCE_URL, OPERATOR_KEY, type Scratch, scratch, seed } from './cli-helpers.ts';
import { type FakeHttpServer, serveFake } from './fake-server.ts';

let upstream: FakeHttpServer;
beforeAll(async () => {
  upstream = await serveFake(new FakeMirakl());
});
afterAll(() => upstream.close());

const made: Scratch[] = [];
const fresh = (extra: Record<string, string> = {}): Scratch => {
  const s = scratch(upstream.endpoint, extra);
  made.push(s);
  return s;
};
afterAll(() => {
  for (const s of made) s.cleanup();
});

describe('admin setup-code', () => {
  it('prints a one-time code alone on stdout, stores only its hash, and replaces an earlier one', async () => {
    const s = fresh();
    const r = await cli(['admin', 'setup-code'], s.env);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.err).toMatch(/valid 60 minutes/);
    expect(r.err).not.toContain(r.out);
    const storage = openSqliteStorage(s.env['MB_DATABASE'] as string);
    const stored = (await storage.settings.get('bootstrap.code')) ?? '';
    expect(stored).not.toContain(r.out);
    expect(stored).toContain(await hashToken(r.out));
    const again = await cli(['admin', 'setup-code', '--ttl-minutes', '5'], s.env);
    expect(again.out).not.toBe(r.out);
    expect((await storage.settings.get('bootstrap.code')) ?? '').not.toContain(await hashToken(r.out));
    await storage.close();
  });

  it('refuses when an owner exists, and takes no secret from the command line', async () => {
    const s = fresh();
    await cli(['admin', 'init', '--name', 'Ada', '--email', 'ada@harbor-lane.example'], s.env);
    const r = await cli(['admin', 'setup-code'], s.env);
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toMatch(/already set up/);
    const bad = await cli(['admin', 'setup-code', '--ttl-minutes', '0'], s.env);
    expect(bad.code).toBe(2);
    const extra = await cli(['admin', 'setup-code', 'sometext'], s.env);
    expect(extra.code).toBe(2);
    expect(extra.out).toBe('');
  });
});

describe('admin init', () => {
  it('creates the first owner, prints the token once, and refuses to run twice', async () => {
    const s = fresh();
    const r = await cli(
      ['admin', 'init', '--name', 'Ada Owner', '--email', 'Ada@Harbor-Lane.example'],
      s.env,
    );
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Created owner ada@harbor-lane\.example/);
    const token = /(mba_[A-Za-z0-9_-]{43})/.exec(r.out)?.[1] as string;
    expect(token).toBeDefined();
    expect(r.err).toBe('');
    const again = await cli(['admin', 'init', '--name', 'Eve', '--email', 'eve@harbor-lane.example'], s.env);
    expect(again.code).toBe(1);
    expect(again.err).toMatch(/already set up/);
    expect(again.out).toBe('');
    // The token is not stored: only its hash is in the database.
    const storage = openSqliteStorage(s.env['MB_DATABASE'] as string);
    const tokens = await storage.tokens.list({ limit: 10 });
    expect(JSON.stringify(tokens.items)).not.toContain(token);
    await storage.close();
  });

  it('--json and --token-only shapes', async () => {
    const s = fresh();
    const r = await cli(
      ['admin', 'init', '--name', 'Ada', '--email', 'ada@harbor-lane.example', '--json'],
      s.env,
    );
    const j = r.json();
    expect(Object.keys(j).sort()).toEqual(['token', 'tokenRecord', 'user']);
    expect(j.token).toMatch(/^mba_/);
    expect(j.tokenRecord.hash).toBeUndefined();
    expect(j.user).toMatchObject({ email: 'ada@harbor-lane.example', role: 'owner' });
    const t = fresh();
    const only = await cli(
      ['admin', 'init', '--name', 'Ada', '--email', 'ada@harbor-lane.example', '--token-only'],
      t.env,
    );
    expect(only.out).toMatch(/^mba_[A-Za-z0-9_-]{43}$/);
  });

  it('points at the recovery command when an earlier init made the owner but no token', async () => {
    const s = fresh();
    const storage = openSqliteStorage(s.env['MB_DATABASE'] as string);
    await storage.migrate();
    await storage.users.create({ name: 'Ada', email: 'ada@harbor-lane.example', role: 'owner' }, Date.now());
    await storage.close();
    const r = await cli(['admin', 'init', '--name', 'Ada', '--email', 'ada@harbor-lane.example'], s.env);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/exists but has no admin token/);
    expect(r.err).toMatch(/admin token create --kind admin --user ada@harbor-lane\.example/);
    // And the recovery works locally.
    const token = await cli(
      [
        'admin',
        'token',
        'create',
        '--kind',
        'admin',
        '--user',
        'ada@harbor-lane.example',
        '--name',
        'recovery',
        '--token-only',
      ],
      s.env,
    );
    expect(token.code).toBe(0);
    expect(token.out).toMatch(/^mba_/);
  });

  it('requires a master key and says how to make one', async () => {
    const s = fresh();
    const { MB_MASTER_KEY: _k, ...env } = s.env;
    const r = await cli(['admin', 'init', '--name', 'Ada', '--email', 'ada@harbor-lane.example'], env);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/MB_MASTER_KEY is not set.*admin key generate/);
    const noOwner = await cli(['admin', 'user', 'list'], s.env);
    expect(noOwner.code).toBe(1);
    expect(noOwner.err).toMatch(/no owner yet.*admin init/);
  });
});

describe('admin: every resource, local, with --json', () => {
  it('walks the whole setup and prints the API shapes', async () => {
    const s = fresh();
    await cli(['admin', 'init', '--name', 'Ada Owner', '--email', 'ada@harbor-lane.example'], s.env);
    const run = async (...args: string[]) => {
      const r = await cli(['admin', ...args, '--json'], s.env);
      expect(r.err, args.join(' ')).toBe('');
      expect(r.code, args.join(' ')).toBe(0);
      return r.json();
    };
    const instance = await run(
      'instance',
      'add',
      '--name',
      'harbor',
      '--url',
      INSTANCE_URL,
      '--environment',
      'production',
    );
    expect(instance).toMatchObject({ name: 'harbor', apiBase: `${INSTANCE_URL}/api` });
    expect((await run('instance', 'list')).items).toHaveLength(1);
    expect(await run('instance', 'show', 'harbor')).toMatchObject({ id: instance.id });

    const cred = await cli(
      [
        'admin',
        'credential',
        'add',
        '--instance',
        'harbor',
        '--name',
        'operator',
        '--role',
        'operator',
        '--secret-env',
        'OP_KEY',
        '--json',
      ],
      { ...s.env, OP_KEY: OPERATOR_KEY },
    );
    expect(cred.code).toBe(0);
    const credential = cred.json();
    expect(credential).toMatchObject({
      name: 'operator',
      role: 'operator',
      authKind: 'bearer',
      instanceId: instance.id,
    });
    expect(credential.validation.status).toBe('ok');
    expect(credential.sealed).toBeUndefined();
    expect(cred.out + cred.err).not.toContain(OPERATOR_KEY);
    expect((await run('credential', 'list', '--instance', 'harbor')).items).toHaveLength(1);
    expect((await run('credential', 'validate', 'operator')).validation.status).toBe('ok');

    const workspace = await run(
      'workspace',
      'add',
      '--slug',
      'harbor',
      '--name',
      'Harbor Lane',
      '--instance',
      'harbor',
      '--credential',
      'operator',
      '--groups',
      'core,orders',
    );
    expect(workspace).toMatchObject({
      slug: 'harbor',
      mode: 'stored',
      groups: ['core', 'orders'],
      customerData: false,
      credentialId: credential.id,
    });
    expect(
      await run('workspace', 'update', 'harbor', '--customer-data', '--name', 'Harbor Lane Market'),
    ).toMatchObject({ customerData: true, name: 'Harbor Lane Market' });
    expect(await run('workspace', 'update', 'harbor', '--no-customer-data')).toMatchObject({
      customerData: false,
    });

    const grace = await run('user', 'add', '--name', 'Grace Member', '--email', 'Grace@harbor-lane.example');
    expect(grace).toMatchObject({ email: 'grace@harbor-lane.example', role: 'member' });
    expect(await run('user', 'update', 'grace@harbor-lane.example', '--name', 'Grace M.')).toMatchObject({
      name: 'Grace M.',
    });
    expect((await run('user', 'list')).items).toHaveLength(2);

    const grant = await run(
      'grant',
      'add',
      '--workspace',
      'harbor',
      '--user',
      'grace@harbor-lane.example',
      '--shop-ids',
      '2001,2002',
    );
    expect(grant).toMatchObject({ groups: ['core', 'orders'], shopIds: [2001, 2002] });
    expect(await run('grant', 'update', grant.id, '--all-shops')).not.toHaveProperty('shopIds');
    expect((await run('grant', 'list', '--workspace', 'harbor')).items).toHaveLength(1);
    expect(await run('grant', 'show', grant.id)).toMatchObject({ id: grant.id });

    // The write switches (ADR-0024): flags on workspace, grant and device token; the local session is the owner.
    expect(await run('workspace', 'update', 'harbor', '--writes', '--writes-experimental')).toMatchObject({
      writes: true,
      writesExperimental: true,
      approvalPolicy: 'panel',
    });
    expect(await run('workspace', 'update', 'harbor', '--approval-policy', 'client')).toMatchObject({
      approvalPolicy: 'client',
    });
    expect(
      await run(
        'workspace',
        'update',
        'harbor',
        '--no-writes',
        '--no-writes-experimental',
        '--approval-policy',
        'panel',
      ),
    ).toMatchObject({ writes: false, writesExperimental: false, approvalPolicy: 'panel' });
    const plainWrite = await cli(
      [
        'admin',
        'token',
        'create',
        '--user',
        'grace@harbor-lane.example',
        '--workspace',
        'harbor',
        '--name',
        'w',
        '--writes',
        '--json',
      ],
      s.env,
    );
    expect(plainWrite.code).toBe(1);
    expect(plainWrite.err).toMatch(/grant does not allow writes/);
    expect(await run('grant', 'update', grant.id, '--writes')).toMatchObject({ writes: true });
    const writeToken = (
      await cli(
        [
          'admin',
          'token',
          'create',
          '--user',
          'grace@harbor-lane.example',
          '--workspace',
          'harbor',
          '--name',
          'writer',
          '--writes',
          '--json',
        ],
        s.env,
      )
    ).json();
    expect(writeToken).toMatchObject({ kind: 'device', name: 'writer', writes: true });
    expect(await run('grant', 'update', grant.id, '--no-writes')).toMatchObject({ writes: false });
    expect((await run('token', 'revoke', writeToken.id)).revokedAt).toBeTypeOf('number');

    const tokenResult = await cli(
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
        '--json',
      ],
      s.env,
    );
    const token = tokenResult.json();
    expect(token.token).toMatch(/^mbd_[A-Za-z0-9_-]{43}$/);
    expect(token).toMatchObject({ kind: 'device', name: 'laptop' });
    expect(token.hash).toBeUndefined();
    const listed = await cli(['admin', 'token', 'list', '--json'], s.env);
    expect(listed.out).not.toContain(token.token);
    // The local sessions' own tokens are hidden from the list unless asked for.
    expect(listed.json().items.filter((t: { name: string }) => t.name === 'local-cli')).toHaveLength(0);
    const all = await cli(['admin', 'token', 'list', '--all', '--json'], s.env);
    expect(all.json().items.some((t: { name: string }) => t.name === 'local-cli')).toBe(true);
    expect((await run('token', 'show', token.id)).id).toBe(token.id);
    expect((await run('token', 'revoke', token.id)).revokedAt).toBeTypeOf('number');

    // Human output is a table, JSON the API's.
    const table = await cli(['admin', 'workspace', 'list'], s.env);
    expect(table.out.split('\n')[0]).toMatch(/^ID\s+SLUG\s+NAME\s+MODE/);
    expect(table.out).toContain('harbor');
    expect((await cli(['admin', 'instance', 'list'], { ...s.env })).out).toContain(`${INSTANCE_URL}/api`);

    // Removal respects the API's rules (an instance in use), then goes bottom-up.
    const blocked = await cli(['admin', 'instance', 'remove', 'harbor'], s.env);
    expect(blocked.code).toBe(1);
    expect(blocked.err).toMatch(/MB_CONFLICT/);
    expect((await cli(['admin', 'grant', 'remove', grant.id], s.env)).code).toBe(0);
    expect((await cli(['admin', 'workspace', 'remove', 'harbor'], s.env)).code).toBe(0);
    expect((await cli(['admin', 'credential', 'remove', 'operator'], s.env)).code).toBe(0);
    expect((await cli(['admin', 'instance', 'remove', 'harbor'], s.env)).code).toBe(0);
    expect((await run('instance', 'list')).items).toHaveLength(0);

    // Audit: every mutation left a row (written with the change), attributed to the owner.
    const audit = await run('audit', 'list', '--limit', '100');
    const actions = audit.items.map((r: { action: string }) => r.action);
    for (const a of [
      'instance.create',
      'credential.create',
      'workspace.create',
      'grant.create',
      'token.create',
      'token.revoke',
      'grant.delete',
      'workspace.delete',
      'credential.delete',
      'instance.delete',
    ])
      expect(actions, a).toContain(a);
    expect(JSON.stringify(audit)).not.toContain(OPERATOR_KEY);
    expect(JSON.stringify(audit)).not.toContain(token.token);
    expect((await run('audit', 'list', '--limit', '3')).items).toHaveLength(3);
  });

  it('applies the API validation, owner rules and URL policy, and writes refusals to the audit', async () => {
    const s = fresh();
    await seed(s.env);
    const bad = await cli(
      ['admin', 'workspace', 'add', '--slug', 'Not A Slug', '--name', 'x', '--instance', 'harbor'],
      s.env,
    );
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/slug/);
    expect(bad.err).toMatch(/MB_INPUT_INVALID/);
    // URL policy (P2-15): https, mirakl.net or an allowed domain, no credentials.
    for (const url of [
      'http://harbor.mirakl.net',
      'https://evil.example.com',
      'https://user:pw@harbor2.mirakl.net',
    ]) {
      const r = await cli(['admin', 'instance', 'add', '--name', 'other', '--url', url], s.env);
      expect(r.code, url).toBe(1);
      expect(r.err, url).toMatch(/MB_INPUT_INVALID/);
    }
    // Loopback is allowed only in test mode.
    const strict = { ...s.env, MB_TEST_MODE: 'false' } as Record<string, string | undefined>;
    delete strict['MB_TEST_ENDPOINT'];
    const loop = await cli(
      ['admin', 'instance', 'add', '--name', 'local', '--url', 'http://127.0.0.1:9/api'],
      strict as Record<string, string>,
    );
    expect(loop.err).toMatch(/loopback addresses are only allowed in test mode/);
    // A key the instance does not accept is refused by the probe, and nothing is stored.
    const wrong = await cli(
      [
        'admin',
        'credential',
        'add',
        '--instance',
        'harbor',
        '--name',
        'second',
        '--role',
        'operator',
        '--secret-stdin',
      ],
      s.env,
      'not-a-valid-operator-key\n',
    );
    expect(wrong.code).toBe(1);
    expect(wrong.err).toMatch(/Nothing was stored/);
    expect(wrong.err + wrong.out).not.toContain('not-a-valid-operator-key');
    expect((await cli(['admin', 'credential', 'list', '--json'], s.env)).json().items).toHaveLength(1);
    // Refusals are audited.
    const audit = (await cli(['admin', 'audit', 'list', '--limit', '100', '--json'], s.env)).json();
    expect(
      audit.items.some(
        (r: { action: string; outcome: string }) =>
          r.action === 'workspace.create' && r.outcome === 'refused',
      ),
    ).toBe(true);
  });

  it('refuses unknown names, ambiguous references and bad options with exit code 2', async () => {
    const s = fresh();
    await seed(s.env);
    const missing = await cli(['admin', 'workspace', 'show', 'nope'], s.env);
    expect([missing.code, missing.err]).toEqual([
      2,
      expect.stringMatching(/No workspace matches that reference/),
    ]);
    expect((await cli(['admin', 'frobnicate', 'now'], s.env)).code).toBe(2);
    expect((await cli(['admin', 'user', 'add', '--name', 'x'], s.env)).err).toMatch(/--email is required/);
    expect((await cli(['admin', 'user', 'list', '--bogus'], s.env)).err).toMatch(/Unknown option --bogus/);
    expect((await cli(['admin', 'grant', 'show', 'not-an-id'], s.env)).err).toMatch(/not a grant id/);
    expect((await cli(['admin', 'help'], s.env)).out).toMatch(/--secret-stdin/);
    expect((await cli(['admin', 'user', 'add', '--help'], s.env)).out).toMatch(/user add --name/);
  });
});

describe('admin: audit purge', () => {
  it('deletes rows older than the retention (or --before), owners only, as JSON or text', async () => {
    const s = fresh({ MB_AUDIT_RETENTION_DAYS: '30' });
    await seed(s.env);
    const storage = openSqliteStorage(s.env['MB_DATABASE'] as string);
    await storage.audit.append({ at: 1_000, kind: 'tool', action: 'whoami', outcome: 'ok' });
    await storage.audit.append({ at: 2_000, kind: 'tool', action: 'whoami', outcome: 'ok' });
    await storage.close();
    const r = await cli(['admin', 'audit', 'purge', '--json'], s.env);
    expect(r.code).toBe(0);
    const j = r.json();
    expect(Object.keys(j).sort()).toEqual(['before', 'complete', 'deleted']);
    expect(j.deleted).toBe(2);
    expect(j.complete).toBe(true);
    const text = await cli(['admin', 'audit', 'purge', '--before', '2026-01-01'], s.env);
    expect(text.out).toMatch(/^Deleted 0 audit row\(s\) older than 2026-01-01T00:00:00\.000Z\.$/);
    const bad = await cli(['admin', 'audit', 'purge', '--before', 'yesterday-ish'], s.env);
    expect(bad.code).toBe(2);
    // The purge itself is audited and survives it.
    const audit = (await cli(['admin', 'audit', 'list', '--json'], s.env)).json();
    expect(audit.items.some((r: { action: string }) => r.action === 'audit.purge')).toBe(true);
  });
});

describe('admin: master keys', () => {
  it('key generate prints a key of the version asked for', async () => {
    const r = await cli(['admin', 'key', 'generate', '--version', '3'], { PATH: '' });
    expect(r.out).toMatch(/^v3:[A-Za-z0-9_-]{43}$/);
    expect(r.err).toMatch(/Keep it outside the database/);
    expect(r.err).not.toContain(r.out);
    const j = (await cli(['admin', 'key', 'generate', '--json'], {})).json();
    expect(j).toMatchObject({ version: 1 });
    expect(j.key).toMatch(/^v1:/);
    expect((await cli(['admin', 'key', 'generate', '--version', '0'], {})).code).toBe(2);
  });

  it('key rotate re-wraps with the previous key, reports progress on stderr, and is resumable', async () => {
    const s = fresh();
    await seed(s.env);
    // Second credential so progress has something to count.
    const second = await cli(
      [
        'admin',
        'credential',
        'add',
        '--instance',
        'harbor',
        '--name',
        'operator2',
        '--role',
        'operator',
        '--secret-env',
        'OP_KEY',
      ],
      { ...s.env, OP_KEY: OPERATOR_KEY },
    );
    expect(second.code).toBe(0);
    const v2 = generateMasterKey(2);
    const rotated = { ...s.env, MB_MASTER_KEY: v2, MB_MASTER_KEY_PREVIOUS: s.masterKey };
    const r = await cli(['admin', 'key', 'rotate', '--json'], rotated);
    expect(r.code).toBe(0);
    expect(r.json()).toEqual({ rewrapped: 2, version: 2 });
    expect(r.err).toMatch(/Re-wrapping stored secrets under master key v2/);
    expect(r.err).not.toContain(v2.slice(3));
    expect(r.err).not.toContain(s.masterKey.slice(3));
    // Nothing left to do; running again is harmless.
    expect((await cli(['admin', 'key', 'rotate', '--json'], rotated)).json().rewrapped).toBe(0);
    // The data opens with the new key alone ...
    const only = { ...s.env, MB_MASTER_KEY: v2 };
    expect((await cli(['admin', 'credential', 'validate', 'operator', '--json'], only)).code).toBe(0);
    // ... and no longer with the old one alone.
    const old = await cli(['admin', 'credential', 'validate', 'operator'], s.env);
    expect(old.code).toBe(1);
    expect(old.err).toMatch(/stored secret could not be opened/);
    // Rotating without the previous key fails closed with the hint, and nothing is lost.
    const s2 = fresh();
    await seed(s2.env);
    const missing = await cli(['admin', 'key', 'rotate'], { ...s2.env, MB_MASTER_KEY: generateMasterKey(2) });
    expect(missing.code).toBe(1);
    expect(missing.err).toMatch(/No master key of version 1 is configured.*MB_MASTER_KEY_PREVIOUS.*resumes/s);
    expect((await cli(['admin', 'credential', 'validate', 'operator'], s2.env)).code).toBe(0);
    // Remote is refused.
    expect((await cli(['admin', 'key', 'rotate', '--remote'], rotated)).code).toBe(2);
  });
});
