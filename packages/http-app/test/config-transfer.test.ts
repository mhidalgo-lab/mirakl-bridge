// SPDX-License-Identifier: Apache-2.0
// Configuration files (P8-05, ADR-0031): round trip between two servers, what is refused (wrong passphrase, any change
// to a protected file, hostile parameters and content), conflicts, the switches, and all-or-nothing. No plaintext
// secret in any file or result.
import {
  CONFIG_KDF_MAX_ITERATIONS,
  credentialAad,
  fileMac,
  openFileKeys,
  seal,
  unseal,
} from '@mirakl-bridge/auth';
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
    // It also takes away a quota set here, which is wider access.
    await expect(apply(h, withSecrets, { update: true })).rejects.toThrow(/--allow-wider-access/);
    expect((await h.storage.workspaces.bySlug('harbor'))?.name).toBe('Renamed here');

    await apply(h, withSecrets, { update: true, allowWiderAccess: true });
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
    // Change the key on the target, directly in storage.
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
      [(d) => delete d.grants.find((g: Doc) => g.workspace === 'harbor').shopIds, /shopIds/],
      [(d) => delete d.grants[0].quotas, /quotas/],
      [(d) => delete d.grants[0].quotas.callsPerDay, /quotas/],
      [(d) => delete d.workspaces[0].quotas, /quotas/],
      [(d) => delete d.workspaces[0].quotas.upstreamPerMonth, /quotas/],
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
    const proto = `{"__proto__": {"a": 1},${plain.slice(plain.indexOf('{') + 1)}`;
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

/** A server that already holds the configuration, and the unprotected file edited by `change`. */
async function imported(): Promise<Harness> {
  const h = await target();
  await apply(h, withSecrets);
  return h;
}
const edited = (change: (d: Doc) => void): string => {
  const d = JSON.parse(plain);
  change(d);
  return JSON.stringify(d);
};
const harbor = (d: Doc) => d.workspaces.find((w: Doc) => w.slug === 'harbor');
const graces = (d: Doc) => d.grants.find((g: Doc) => g.email === GRACE);
const dry = (h: Harness, text: string, more: Parameters<typeof importConfig>[2] = {}) =>
  importConfig(h.deps, text, more);
const state = async (h: Harness) =>
  JSON.stringify([(await h.storage.workspaces.list()).items, (await h.storage.grants.list()).items]);

describe('what a dry run shows', () => {
  it('lists every value of a new record', async () => {
    const plan = await run(await target(), withSecrets);
    const values = (name: string, kind: string) =>
      plan.items.find((i) => i.name === name && i.kind === kind)?.values;
    expect(values('harbor', 'instance')).toEqual({ apiBase: `${URL_A}/api`, tokenUrl: 'default' });
    expect(values('harbor', 'workspace')).toMatchObject({
      mode: 'stored',
      instance: 'harbor',
      apiBase: `${URL_A}/api`,
      credential: 'operator',
      groups: ['core'],
      customerData: true,
      quotas: { callsPerDay: 100, callsPerMonth: 'unlimited' },
    });
    expect(values('own-keys', 'workspace')).toMatchObject({ mode: 'personal', apiBase: `${URL_A}/api` });
    expect(values(`${GRACE} on harbor`, 'grant')).toMatchObject({
      groups: ['core'],
      shops: [3, 7],
      quotas: { callsPerDay: 'unlimited', callsPerMonth: 'workspace' },
    });
  });

  it('shows what an update changes, from and to', async () => {
    const h = await imported();
    const plan = await dry(
      h,
      edited((d) => (graces(d).shopIds = 'all')),
      { update: true },
    );
    expect(plan.items.find((i) => i.action === 'update')?.changes).toEqual([
      { field: 'shopIds', from: [3, 7], to: 'all' },
    ]);
  });
});

describe('wider access', () => {
  const cases: Array<[string, (d: Doc) => void, RegExp]> = [
    ['more grant groups', (d) => graces(d).groups.push('orders'), /grant .*more groups \(orders\)/],
    ['one more shop', (d) => graces(d).shopIds.push(9), /grant .*more shops \(3, 7, 9\)/],
    ['all shops', (d) => (graces(d).shopIds = 'all'), /grant .*more shops \(all\)/],
    ['a lifted grant quota', (d) => (graces(d).quotas.upstreamPerDay = 'unlimited'), /grant .*quota/],
    ['more workspace groups', (d) => harbor(d).groups.push('orders'), /workspace harbor: more groups/],
    ['a higher workspace quota', (d) => (harbor(d).quotas.callsPerDay = 101), /workspace harbor: quota/],
    [
      'a removed workspace quota',
      (d) => (harbor(d).quotas.callsPerDay = 'unlimited'),
      /workspace harbor: quota/,
    ],
  ];
  it.each(cases)('%s needs its own flag', async (_name, change, pattern) => {
    const h = await imported();
    const [g] = (await h.storage.grants.list()).items;
    await h.storage.grants.update(g?.id as string, { quotas: { upstreamPerDay: 50 } });
    const file = edited((d) => {
      graces(d).quotas.upstreamPerDay = 50;
      change(d);
    });
    const before = await state(h);
    const plan = await dry(h, file, { update: true });
    expect(plan.wider.join('\n')).toMatch(pattern);
    await expect(dry(h, file, { update: true, apply: true, allowSwitches: true })).rejects.toThrow(
      /--allow-wider-access/,
    );
    expect(await state(h)).toBe(before);
    await dry(h, file, { update: true, apply: true, allowWiderAccess: true });
    expect(await state(h)).not.toBe(before);
  });

  it('is not needed to narrow', async () => {
    const h = await imported();
    const file = edited((d) => {
      graces(d).shopIds = [3];
      graces(d).groups = [];
      graces(d).quotas.callsPerDay = 1;
      harbor(d).quotas.callsPerDay = 10;
    });
    const plan = await dry(h, file, { update: true, apply: true });
    expect(plan.wider).toEqual([]);
    expect(plan.applied).toBe(true);
  });

  it('covers a new workspace on a credential of this server, and new grants to it or for all shops', async () => {
    const h = await imported();
    await ok(h, 'POST', '/users', { name: 'Linus', email: LINUS });
    const file = edited((d) => {
      d.workspaces.push({ ...harbor(d), slug: 'second', customerData: false });
      d.grants.push({ ...graces(d), workspace: 'second', shopIds: 'all' });
      d.grants.push({ ...graces(d), email: LINUS });
    });
    const plan = await dry(h, file);
    expect(plan.wider).toEqual([
      'workspace second: new, on the credential harbor/operator of this server',
      `grant ${GRACE} on second: new, for all shops`,
      `grant ${LINUS} on harbor: new, on a workspace with a credential of this server`,
    ]);
    await expect(dry(h, file, { apply: true })).rejects.toThrow(/workspace second/);
    expect(await h.storage.workspaces.bySlug('second')).toBeUndefined();
    await dry(h, file, { apply: true, allowWiderAccess: true });
    expect(await h.storage.workspaces.bySlug('second')).toBeDefined();
  });
});

describe('a credential that differs here', () => {
  it.each([
    ['shopId', (c: Doc) => (c.shopId = 5)],
    ['authKind', (c: Doc) => (c.authKind = 'api-key')],
  ])('by %s: nothing of the file is put on it', async (field, change) => {
    const h = await imported();
    const file = edited((d) => {
      change(d.credentials[0]);
      d.workspaces.push({ ...harbor(d), slug: 'second' });
      d.grants.push({ ...graces(d), workspace: 'second' });
    });
    const plan = await dry(h, file, { apply: true, allowSwitches: true, allowWiderAccess: true });
    expect(item(plan, 'harbor/operator')).toMatchObject({ action: 'skip', fields: [field] });
    expect(item(plan, 'second')).toMatchObject({ action: 'skip' });
    expect(item(plan, `${GRACE} on second`)).toMatchObject({ action: 'skip' });
    expect(await h.storage.workspaces.bySlug('second')).toBeUndefined();
  });
});

describe('a record that changes between the plan and the write', () => {
  const meanwhile: Array<[string, (h: Harness) => Promise<unknown>]> = [
    [
      'a removed grant',
      async (h) => {
        const [g] = (await h.storage.grants.list()).items;
        await h.storage.grants.delete(g?.id as string, h.clock.t);
      },
    ],
    [
      'an edited workspace',
      async (h) => {
        const w = await h.storage.workspaces.bySlug('harbor');
        await h.storage.workspaces.update(w?.id as string, { groups: [] });
      },
    ],
    [
      'a rotated key',
      async (h) => {
        const [c] = (await h.storage.credentials.list()).items;
        if (c === undefined) throw new Error('no credential');
        await h.storage.credentials.updateSealed(
          c.id,
          await seal(h.deps.keyring, 'rotated-key-00001', credentialAad(c)),
        );
      },
    ],
  ];
  it.each(meanwhile)('%s fails the whole import', async (_name, change) => {
    const h = await imported();
    const [c] = (await h.storage.credentials.list()).items;
    if (c === undefined) throw new Error('no credential');
    // The target holds an older key, so the file's secret and grant both make updates.
    await h.storage.credentials.updateSealed(
      c.id,
      await seal(h.deps.keyring, 'older-key-0000001', credentialAad(c)),
    );
    const [g] = (await h.storage.grants.list()).items;
    await h.storage.grants.update(g?.id as string, { groups: [] });
    const rows = async () => (await h.storage.audit.list({ limit: 100 })).items.length;
    let audited = 0;
    let after = '';
    const snapshot = async () => JSON.stringify([await state(h), (await h.storage.credentials.list()).items]);
    const storage: Storage = {
      ...h.storage,
      config: {
        apply: async (changes, now) => {
          await change(h);
          audited = await rows();
          after = await snapshot();
          await h.storage.config.apply(changes, now);
        },
      },
    };
    await expect(
      importConfig({ ...h.deps, storage }, withSecrets, {
        passphrase: PASS,
        apply: true,
        update: true,
        allowWiderAccess: true,
      }),
    ).rejects.toThrow(/changed or was removed/);
    expect(await snapshot()).toBe(after);
    expect(await rows()).toBe(audited);
  });
});

describe('grant switches', () => {
  for (const name of ['customerData', 'accounting', 'writes'] as const) {
    it(`${name} needs the flag on a new grant and on an update`, async () => {
      const h = await imported();
      const on = edited((d) => (graces(d)[name] = true));
      await expect(dry(h, on, { update: true, apply: true })).rejects.toThrow(/--allow-switches/);
      expect((await dry(h, on, { update: true })).switches).toEqual([`grant ${GRACE} on harbor: ${name} on`]);
      const [g] = (await h.storage.grants.list()).items;
      await h.storage.grants.delete(g?.id as string, h.clock.t);
      expect((await dry(h, on)).switches).toEqual([`grant ${GRACE} on harbor: ${name} on`]);
      await expect(dry(h, on, { apply: true, allowWiderAccess: true })).rejects.toThrow(/--allow-switches/);
      expect((await h.storage.grants.list()).items).toEqual([]);
    });
  }
});

describe('a secret moved inside a re-authenticated file', () => {
  async function resigned(change: (d: Doc) => void): Promise<string> {
    const d = JSON.parse(withSecrets);
    change(d);
    d.mac = await fileMac(await openFileKeys(PASS, d.protection), d);
    return JSON.stringify(d);
  }
  it.each([
    [
      'to another credential',
      (d: Doc) => {
        d.credentials[0].name = 'another';
        harbor(d).credential = 'another';
      },
    ],
    ['to another address', (d: Doc) => (d.instances[0].apiBase = 'https://elsewhere.mirakl.net/api')],
    ['to another token URL', (d: Doc) => (d.instances[0].tokenUrl = 'https://auth.mirakl.net/oauth/token')],
    ['to another shop', (d: Doc) => (d.credentials[0].shopId = 5)],
  ])('%s is refused', async (_name, change) => {
    const h = await target();
    await expect(run(h, await resigned(change), { apply: true, allowSwitches: true })).rejects.toThrow(
      /does not belong/,
    );
    expect(await counts(h.storage)).toEqual([0, 0, 0, 0]);
  });
});

describe('names the admin API accepts', () => {
  it('export and import unchanged', async () => {
    const h = await source();
    const name = 'Harbor \u202elane\u0085';
    const w = await h.storage.workspaces.bySlug('harbor');
    await ok(h, 'PATCH', `/workspaces/${w?.id}`, { name });
    const file = (await exportConfig(h.deps)).text;
    const t = await target();
    await dry(t, file, { apply: true, allowSwitches: true });
    expect(await t.storage.workspaces.bySlug('own-keys')).toBeDefined();
    expect(JSON.parse(file).workspaces[0].name).toBe(name);
  });
});
