// SPDX-License-Identifier: Apache-2.0
// Configuration files (P8-05, ADR-0031): round trip between two servers, what is refused (wrong passphrase, any change
// to a protected file, hostile parameters and content), conflicts, the switches, and all-or-nothing. No plaintext
// secret in any file or result.
import { CONFIG_KDF_MAX_ITERATIONS, credentialAad, unseal } from '@mirakl-bridge/auth';
import type { Storage } from '@mirakl-bridge/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { FAKE_OPERATOR_KEY } from '../../core/test/harness/index.ts';
import { exportConfig } from '../src/config-transfer/export.ts';
import { CONFIG_FILE_MAX_BYTES, ConfigFileError } from '../src/config-transfer/format.ts';
import { type ImportPlan, importConfig } from '../src/config-transfer/import.ts';
import { type Harness, setup } from './admin-harness.ts';

const PASS = 'harbor lane lighthouse 7';
const URL_A = 'https://harbor-lane.mirakl.net';
const GRACE = 'grace@harbor-lane.example';
const LINUS = 'linus@harbor-lane.example';

// biome-ignore lint/suspicious/noExplicitAny: tests edit the parsed file freely
type Doc = any;

async function ok(h: Harness, method: string, path: string, body?: unknown): Promise<Doc> {
  const r = await h.call(h.ownerToken, method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path}: ${r.text}`);
  return r.json;
}

/** A server with an instance, a shared credential, a stored and a personal workspace, two people and their grants. */
async function source(): Promise<Harness> {
  const h = await setup();
  const instance = await ok(h, 'POST', '/instances', { name: 'harbor', apiBase: URL_A });
  const credential = await ok(h, 'POST', '/credentials', {
    instanceId: instance.id,
    name: 'operator',
    role: 'operator',
    authKind: 'bearer',
    secret: FAKE_OPERATOR_KEY,
  });
  const main = await ok(h, 'POST', '/workspaces', {
    slug: 'harbor',
    name: 'Harbor Lane',
    instanceId: instance.id,
    credentialId: credential.id,
    groups: ['core'],
    customerData: true,
    quotas: { callsPerDay: 100 },
  });
  const own = await ok(h, 'POST', '/workspaces', {
    slug: 'own-keys',
    name: 'Own keys',
    mode: 'personal',
    role: 'seller',
    instanceId: instance.id,
    groups: ['core'],
  });
  const grace = await ok(h, 'POST', '/users', { name: 'Grace', email: GRACE });
  const linus = await ok(h, 'POST', '/users', { name: 'Linus', email: LINUS });
  await ok(h, 'POST', '/grants', {
    workspaceId: main.id,
    userId: grace.id,
    groups: ['core'],
    shopIds: [7, 3],
    quotas: { callsPerDay: 'unlimited' },
  });
  await ok(h, 'POST', '/grants', { workspaceId: own.id, userId: linus.id, groups: ['core'] });
  return h;
}

/** An empty server that knows Grace (not Linus). */
async function target(): Promise<Harness> {
  const h = await setup();
  await ok(h, 'POST', '/users', { name: 'Grace', email: GRACE });
  return h;
}

const run = (h: Harness, text: string, more: Parameters<typeof importConfig>[2] = {}): Promise<ImportPlan> =>
  importConfig(h.deps, text, { passphrase: PASS, ...more });
const apply = (
  h: Harness,
  text: string,
  more: Parameters<typeof importConfig>[2] = {},
): Promise<ImportPlan> => run(h, text, { apply: true, allowSwitches: true, ...more });

const counts = async (s: Storage): Promise<number[]> => [
  (await s.instances.list()).items.length,
  (await s.credentials.list()).items.length,
  (await s.workspaces.list()).items.length,
  (await s.grants.list()).items.length,
];
const item = (plan: ImportPlan, name: string) => plan.items.find((i) => i.name === name);

let src: Harness;
let withSecrets: string;
let plain: string;
beforeAll(async () => {
  src = await source();
  withSecrets = (await exportConfig(src.deps, PASS)).text;
  plain = (await exportConfig(src.deps)).text;
});

describe('export', () => {
  it('holds the configuration and no plaintext secret, id, token or identity', () => {
    for (const text of [withSecrets, plain]) {
      expect(text).not.toContain(FAKE_OPERATOR_KEY);
      expect(text).not.toContain(PASS);
      expect(text).not.toMatch(/\b(ins|crd|wsp|grt|usr|tok)_[a-z2-7]{26}\b/);
      expect(text).not.toContain('ada@');
    }
    const doc = JSON.parse(withSecrets);
    expect(doc.credentials[0].secret).toBeDefined();
    expect(doc.grants).toHaveLength(2);
    expect(JSON.parse(plain).credentials[0].secret).toBeUndefined();
    expect(JSON.parse(plain).mac).toBeUndefined();
  });

  it('refuses a weak passphrase, and is audited', async () => {
    for (const weak of ['short one', 'a'.repeat(40)])
      await expect(exportConfig(src.deps, weak)).rejects.toThrow(/passphrase/i);
    const actions = (await src.storage.audit.list({ limit: 100 })).items.map((a) => a.action);
    expect(actions).toContain('config.export');
    expect(actions).toContain('config.export-secrets');
  });
});

describe('import', () => {
  it('is a dry run by default', async () => {
    const h = await target();
    const plan = await run(h, withSecrets);
    expect(plan.applied).toBe(false);
    expect(plan.authenticated).toBe(true);
    expect(await counts(h.storage)).toEqual([0, 0, 0, 0]);
  });

  it('round trips, re-seals under the target key, skips unknown people, and is idempotent', async () => {
    const h = await target();
    const plan = await apply(h, withSecrets);
    expect(plan.applied).toBe(true);
    expect(item(plan, `${LINUS} on own-keys`)).toMatchObject({ action: 'skip' });
    expect(await counts(h.storage)).toEqual([1, 1, 2, 1]);
    const [c] = (await h.storage.credentials.list()).items;
    if (c === undefined) throw new Error('no credential');
    expect((await unseal(h.deps.keyring, c.sealed, credentialAad(c))).reveal()).toBe(FAKE_OPERATOR_KEY);
    const w = await h.storage.workspaces.bySlug('harbor');
    expect(w).toMatchObject({ customerData: true, quotas: { callsPerDay: 100 }, credentialId: c.id });
    const [g] = (await h.storage.grants.list()).items;
    expect(g).toMatchObject({ shopIds: [3, 7], quotas: { callsPerDay: 'unlimited' } });
    // The same configuration comes out again.
    const again = JSON.parse((await exportConfig(h.deps)).text);
    const before = JSON.parse(plain);
    for (const k of ['instances', 'workspaces'] as const) expect(again[k]).toEqual(before[k]);
    const second = await apply(h, withSecrets, { update: true });
    expect(second.items.filter((i) => i.action === 'create' || i.action === 'update')).toEqual([]);
    const audit = (await h.storage.audit.list({ limit: 100 })).items.map((a) => a.action);
    for (const a of ['config.import', 'instance.create', 'credential.create', 'grant.create'])
      expect(audit).toContain(a);
    expect(JSON.stringify([plan, second, h.logs])).not.toContain(FAKE_OPERATOR_KEY);
  });

  it('without secrets: creates no credential and nothing that needs one', async () => {
    const h = await target();
    const plan = await importConfig(h.deps, plain, { apply: true, allowSwitches: true });
    expect(plan.authenticated).toBe(false);
    expect(item(plan, 'harbor/operator')?.reason).toMatch(/no secret/);
    expect(item(plan, 'harbor')).toBeDefined();
    expect(await counts(h.storage)).toEqual([1, 0, 1, 0]);
  });

  it('turns on no switch without the flag', async () => {
    const h = await target();
    const dry = await run(h, withSecrets);
    expect(dry.switches).toEqual(['workspace harbor: customerData on']);
    await expect(run(h, withSecrets, { apply: true })).rejects.toThrow(/--allow-switches/);
    expect(await counts(h.storage)).toEqual([0, 0, 0, 0]);
  });
});

describe('conflicts', () => {
  async function changed(): Promise<Harness> {
    const h = await target();
    await apply(h, withSecrets);
    const w = await h.storage.workspaces.bySlug('harbor');
    await h.storage.workspaces.update(w?.id as string, {
      name: 'Renamed here',
      customerData: false,
      quotas: { upstreamPerDay: 5 },
    });
    const [g] = (await h.storage.grants.list()).items;
    await h.storage.grants.update(g?.id as string, { shopIds: null, quotas: { callsPerDay: null } });
    return h;
  }

  it('leaves existing records alone by default, and changes them with update', async () => {
    const h = await changed();
    const kept = await apply(h, withSecrets);
    expect(item(kept, 'harbor')).toBeDefined();
    expect(kept.items.filter((i) => i.action === 'update')).toEqual([]);
    expect((await h.storage.workspaces.bySlug('harbor'))?.name).toBe('Renamed here');

    await expect(run(h, withSecrets, { apply: true, update: true })).rejects.toThrow(/switch/);
    expect((await h.storage.workspaces.bySlug('harbor'))?.name).toBe('Renamed here');

    await apply(h, withSecrets, { update: true });
    const w = await h.storage.workspaces.bySlug('harbor');
    expect(w).toMatchObject({ name: 'Harbor Lane', customerData: true });
    expect(w?.quotas).toEqual({ callsPerDay: 100 });
    const [g] = (await h.storage.grants.list()).items;
    expect(g).toMatchObject({ shopIds: [3, 7], quotas: { callsPerDay: 'unlimited' } });
  });

  it('never moves where stored keys are sent, and skips what depends on a differing record', async () => {
    const h = await target();
    await ok(h, 'POST', '/instances', { name: 'harbor', apiBase: 'https://harbor-lane-test.mirakl.net' });
    const plan = await apply(h, withSecrets, { update: true });
    expect(plan.items.every((i) => i.action === 'skip')).toBe(true);
    expect(await counts(h.storage)).toEqual([1, 0, 0, 0]);
    expect((await h.storage.instances.byName('harbor'))?.apiBase).toContain('-test.');
  });

  it('replaces a different secret only with update', async () => {
    const h = await target();
    await apply(h, withSecrets);
    const [c] = (await h.storage.credentials.list()).items;
    const other = JSON.parse(withSecrets);
    expect(other.credentials).toHaveLength(1);
    const srcTwo = await source();
    const [theirs] = (await srcTwo.storage.credentials.list()).items;
    await ok(srcTwo, 'PUT', `/credentials/${theirs?.id}/secret`, { secret: FAKE_OPERATOR_KEY });
    // Change the key on the target, directly in storage.
    const { seal } = await import('@mirakl-bridge/auth');
    await h.storage.credentials.updateSealed(
      c?.id as string,
      await seal(h.deps.keyring, 'another-key-0001', credentialAad(c as NonNullable<typeof c>)),
    );
    expect(item(await apply(h, withSecrets), 'harbor/operator')).toMatchObject({ action: 'skip' });
    expect(item(await apply(h, withSecrets, { update: true }), 'harbor/operator')).toMatchObject({
      action: 'update',
    });
    const now = await h.storage.credentials.get(c?.id as string);
    expect((await unseal(h.deps.keyring, now?.sealed as never, credentialAad(now as never))).reveal()).toBe(
      FAKE_OPERATOR_KEY,
    );
  });
});

describe('refused files', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await target();
  });
  const refused = async (text: string, pattern: RegExp, passphrase: string | null = PASS) => {
    const error = await importConfig(h.deps, text, {
      apply: true,
      allowSwitches: true,
      ...(passphrase === null ? {} : { passphrase }),
    }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ConfigFileError);
    expect((error as Error).message).toMatch(pattern);
    expect((error as Error).message).not.toContain(FAKE_OPERATOR_KEY);
    expect(await counts(h.storage)).toEqual([0, 0, 0, 0]);
  };
  const edit = (change: (d: Doc) => void, base = withSecrets): string => {
    const d = JSON.parse(base);
    change(d);
    return JSON.stringify(d);
  };

  it('wrong or missing passphrase', async () => {
    await refused(withSecrets, /Wrong passphrase/, 'not the passphrase at all');
    await refused(withSecrets, /protected/, null);
  });

  it('a change to any value of a protected file', async () => {
    const paths: Array<Array<string | number>> = [];
    const walk = (v: unknown, path: Array<string | number>): void => {
      if (v !== null && typeof v === 'object')
        for (const [k, x] of Object.entries(v)) walk(x, [...path, Array.isArray(v) ? Number(k) : k]);
      else paths.push(path);
    };
    walk(JSON.parse(withSecrets), []);
    expect(paths.length).toBeGreaterThan(40);
    for (const path of paths) {
      const text = edit((d) => {
        let at = d;
        for (const k of path.slice(0, -1)) at = at[k];
        const k = path.at(-1) as string;
        const v = at[k];
        at[k] =
          typeof v === 'boolean'
            ? !v
            : typeof v === 'number'
              ? v + 1
              : `${v[0] === 'A' ? 'B' : 'A'}${v.slice(1)}`;
      });
      await refused(text, /./);
    }
  }, 120_000);

  it('a removed or added part, and stripped protection', async () => {
    await refused(
      edit((d) => d.grants.pop()),
      /changed/,
    );
    await refused(
      edit((d) => (d.extra = 1)),
      /changed/,
    );
    await refused(
      edit((d) => delete d.mac),
      /changed/,
    );
    await refused(
      edit((d) => delete d.protection),
      /parameters/,
    );
    const stripped = edit((d) => {
      delete d.protection;
      delete d.mac;
    });
    await refused(stripped, /not protected/);
    await refused(stripped, /holds secrets/, null);
    await refused(plain, /not protected/);
  });

  it('parameters that would cost unbounded or too little work', async () => {
    for (const iterations of [1, 1000, CONFIG_KDF_MAX_ITERATIONS + 1, 1e12, -1, 600_000.5, '600000'])
      await refused(
        edit((d) => (d.protection.iterations = iterations)),
        /out of bounds/,
      );
    await refused(
      edit((d) => (d.protection.salt = 'A'.repeat(100_000))),
      /out of bounds/,
    );
    await refused(
      edit((d) => (d.protection.kdf = 'none')),
      /out of bounds/,
    );
  });

  it('oversized, malformed and hostile content, without repeating it', async () => {
    await refused(' '.repeat(CONFIG_FILE_MAX_BYTES + 1), /larger/, null);
    await refused('{', /not JSON/, null);
    await refused('[]', /not a mirakl-bridge/, null);
    await refused(
      edit((d) => (d.version = 2), plain),
      /version/,
      null,
    );
    const bad: Array<[(d: Doc) => void, RegExp]> = [
      [(d) => (d['evil-key-zzz'] = 1), /unknown fields/],
      [(d) => (d.instances[0]['evil-key-zzz'] = 1), /instances\[0\]: has unknown fields/],
      [(d) => (d.instances[0].name = 'Evil\u001b[2J'), /instances\[0\]\.name/],
      [(d) => (d.grants[0].email = 'a\u001b@b.example'), /control characters/],
      [(d) => (d.workspaces[0].groups = ['writes']), /tool groups/],
      [(d) => (d.workspaces[0].instance = 'nowhere'), /names no instance/],
      [(d) => (d.workspaces[0].credential = 'nobody'), /names no credential/],
      [(d) => (d.grants[0].workspace = 'nowhere'), /names no workspace/],
      [(d) => d.instances.push(d.instances[0]), /appears twice/],
      [(d) => (d.grants = Array.from({ length: 5001 }, () => d.grants[0])), /grants/],
      [(d) => (d.instances[0].apiBase = 'http://169.254.169.254/api'), /Instance "harbor"/],
      [(d) => (d.instances[0].apiBase = 'https://127.0.0.1/api'), /Instance "harbor"/],
      [(d) => (d.instances[0].apiBase = `${URL_A}/api?x=1`), /Instance "harbor"/],
      [(d) => (d.instances[0].apiBase = URL_A), /normalised/],
      [(d) => (d.instances[0].tokenUrl = 'https://evil.example/token'), /token URL/],
    ];
    for (const [change, pattern] of bad) await refused(edit(change, plain), pattern, null);
    const proto = plain.replace('{', '{"__proto__": {"a": 1},');
    await refused(proto, /unknown fields/, null);
    await refused('{"format":"mirakl-bridge-config","version":1,"mac":"x","protection":null}', /parameters/);
  });
});

describe('atomicity', () => {
  it('a failure in the middle of the batch leaves nothing', async () => {
    const h = await target();
    // A grant for a person who disappears between planning and applying: the last statements of the batch fail.
    const deps = {
      ...h.deps,
      storage: {
        ...h.storage,
        users: { ...h.storage.users, byEmail: async () => ({ id: `usr_${'a'.repeat(26)}` }) as never },
      } as Storage,
    };
    await expect(
      importConfig(deps, withSecrets, { passphrase: PASS, apply: true, allowSwitches: true }),
    ).rejects.toThrow();
    expect(await counts(h.storage)).toEqual([0, 0, 0, 0]);
    const actions = (await h.storage.audit.list({ limit: 100 })).items.map((a) => a.action);
    expect(actions).not.toContain('config.import');
    expect(actions).not.toContain('instance.create');
  });
});
