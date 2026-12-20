// SPDX-License-Identifier: Apache-2.0
import { Secret, TOOL_GROUPS } from '@mirakl-bridge/core';
import type { AccessRow, CredentialRecord, GrantRecord, WorkspaceRecord } from '@mirakl-bridge/storage';
import { describe, expect, it } from 'vitest';
import {
  connectionNameFor,
  credentialAad,
  effectiveGroups,
  generateMasterKey,
  loadKeyring,
  passThroughSecret,
  ResolveError,
  resolveAccess,
  seal,
} from '../src/index.ts';

const NOW = 1_800_000_000_000;
const keyring = await loadKeyring({ current: generateMasterKey(1) });
const SECRET = 'mb-test-op-key-7f3c9a1e5b2d4c6f8a0b';

async function credential(over: Partial<CredentialRecord> = {}): Promise<CredentialRecord> {
  const id = over.id ?? 'crd_AAAAAAAAAAAAAAAAAAAAAAAAAA';
  return {
    id,
    instanceId: 'ins_1',
    name: 'main',
    role: 'operator',
    authKind: 'bearer',
    sealed: await seal(
      keyring,
      SECRET,
      credentialAad({ id, instanceId: over.instanceId ?? 'ins_1', role: over.role ?? 'operator' }),
    ),
    hint: '0b',
    createdAt: 1,
    ...over,
  };
}

function workspace(over: Partial<WorkspaceRecord> = {}): WorkspaceRecord {
  return {
    id: 'wsp_1',
    slug: 'harbor-lane',
    name: 'Harbor Lane',
    mode: 'stored',
    instanceId: 'ins_1',
    credentialId: 'crd_AAAAAAAAAAAAAAAAAAAAAAAAAA',
    role: 'operator',
    groups: ['core', 'orders', 'offers', 'accounting'],
    customerData: true,
    accounting: true,
    writes: false,
    writesExperimental: false,
    approvalPolicy: 'panel',
    createdAt: 1,
    ...over,
  };
}

function grant(over: Partial<GrantRecord> = {}): GrantRecord {
  return {
    id: 'grt_1',
    workspaceId: 'wsp_1',
    userId: 'usr_1',
    groups: ['core', 'orders', 'accounting'],
    customerData: true,
    accounting: true,
    writes: false,
    createdAt: 1,
    ...over,
  };
}

async function row(
  w: Partial<WorkspaceRecord> = {},
  g: Partial<GrantRecord> = {},
  c: Partial<CredentialRecord> | null = {},
): Promise<AccessRow> {
  const ws = workspace(w);
  return {
    token: {
      id: 'tok_1',
      kind: 'device',
      userId: 'usr_1',
      workspaceId: 'wsp_1',
      name: 'laptop',
      hash: 'h',
      createdAt: 1,
      writes: false,
    },
    user: { id: 'usr_1', name: 'A', email: 'a@example.test', role: 'member', createdAt: 1 },
    workspace: ws,
    grant: grant(g),
    instance: { id: 'ins_1', name: 'harbor', apiBase: 'https://harbor-lane.mirakl.net/api', createdAt: 1 },
    ...(c === null ? {} : { credential: await credential({ role: ws.role, ...c }) }),
  };
}

describe('effectiveGroups', () => {
  const cases: Array<[string, string[], string[], boolean, string[]]> = [
    [
      'intersection in catalogue order',
      ['orders', 'core'],
      ['core', 'orders', 'offers'],
      false,
      ['core', 'orders'],
    ],
    ['empty grant', ['core'], [], false, []],
    ['writes never', ['writes', 'core'], ['writes', 'core'], true, ['core']],
    ['unknown names dropped', ['core', 'nope'], ['core', 'nope'], false, ['core']],
    ['accounting needs the switch', ['accounting'], ['accounting'], false, []],
    ['accounting with the switch', ['accounting'], ['accounting'], true, ['accounting']],
    ['accounting needs both lists', ['accounting', 'core'], ['core'], true, ['core']],
  ];
  it.each(cases)('%s', (_n, w, g, acc, expected) => {
    expect(effectiveGroups(w, g, acc)).toEqual(expected);
  });
  it('never exceeds the catalogue', () => {
    expect(effectiveGroups([...TOOL_GROUPS], [...TOOL_GROUPS], true)).not.toContain('writes');
  });
});

describe('resolveAccess: writes (ADR-0024)', () => {
  const on = { writes: true, writesExperimental: true };
  async function access(over: {
    deployment?: boolean;
    w?: Partial<WorkspaceRecord>;
    g?: Partial<GrantRecord>;
    token?: boolean;
  }) {
    const r = await row({ ...on, ...over.w }, { writes: true, ...over.g });
    const withToken = { ...r, token: { ...r.token, writes: over.token ?? true } };
    return resolveAccess(withToken, keyring, { now: NOW, deploymentWrites: over.deployment ?? true });
  }

  it('is on only when every one of the six switches is on', async () => {
    const all = await access({});
    expect(all.writes).toBe(true);
    expect(all.connection.writes).toBe(true);
    expect(all.groups).toContain('writes');
    expect(all.approvalPolicy).toBe('panel');
    for (const off of [
      { deployment: false },
      { w: { writes: false } },
      { w: { writesExperimental: false } },
      { g: { writes: false } },
      { token: false },
    ]) {
      const a = await access(off);
      expect(a.writes, JSON.stringify(off)).toBe(false);
      expect(a.connection.writes).toBeUndefined();
      expect(a.groups).not.toContain('writes');
    }
  });

  it('is off by default and never taken from a stored group list', async () => {
    const a = await resolveAccess(
      await row({ groups: ['writes', 'orders'] }, { groups: ['writes', 'orders'] }),
      keyring,
      {
        now: NOW,
      },
    );
    expect(a.writes).toBe(false);
    expect(a.groups).toEqual(['orders']);
  });

  it('carries the workspace approval policy', async () => {
    expect((await access({ w: { approvalPolicy: 'client' } })).approvalPolicy).toBe('client');
  });

  it('adds the writes group from the switch, not from the lists', () => {
    expect(effectiveGroups(['core'], ['core'], false, true)).toEqual(['core', 'writes']);
  });
});

describe('resolveAccess: switches, groups and allowlist (workspace x grant x role)', () => {
  const bools = [true, false];
  for (const role of ['operator', 'seller'] as const)
    for (const wc of bools)
      for (const gc of bools)
        for (const wa of bools)
          for (const ga of bools)
            for (const allow of [undefined, [3, 1]] as const) {
              const label = `${role} ws.cust=${wc} gr.cust=${gc} ws.acct=${wa} gr.acct=${ga} allow=${allow?.join(',') ?? '-'}`;
              it(label, async () => {
                const r = await row(
                  { role, customerData: wc, accounting: wa },
                  { customerData: gc, accounting: ga, ...(allow === undefined ? {} : { shopIds: allow }) },
                  { authKind: role === 'seller' ? 'api-key' : 'bearer' },
                );
                if (role === 'seller' && allow !== undefined) {
                  await expect(resolveAccess(r, keyring, { now: NOW })).rejects.toMatchObject({
                    code: 'seller-allowlist',
                  });
                  return;
                }
                const a = await resolveAccess(r, keyring, { now: NOW });
                expect(a.connection.customerData).toBe(wc && gc);
                expect(a.connection.accounting).toBe(wa && ga);
                expect(a.groups.includes('accounting')).toBe(wa && ga);
                expect(a.shopScoped).toBe(allow !== undefined);
                expect(a.connection.shopAllowlist).toEqual(allow === undefined ? undefined : [1, 3]);
                expect(a.connection.role).toBe(role);
                expect(a.groups).toEqual(wa && ga ? ['core', 'orders', 'accounting'] : ['core', 'orders']);
                expect(a).toMatchObject({
                  userId: 'usr_1',
                  tokenId: 'tok_1',
                  workspaceId: 'wsp_1',
                  passThrough: false,
                });
              });
            }
});

describe('resolveAccess: credentials', () => {
  it('opens a bearer credential and keeps the secret inside Secret', async () => {
    const a = await resolveAccess(await row(), keyring, { now: NOW });
    expect(a.connection.credentialId).toBe('crd_AAAAAAAAAAAAAAAAAAAAAAAAAA');
    expect(a.connection.auth.kind).toBe('bearer');
    expect(a.connection.auth.kind === 'bearer' && a.connection.auth.secret.reveal()).toBe(SECRET);
    expect(JSON.stringify(a)).not.toContain(SECRET);
    expect(a.connection.apiBase).toBe('https://harbor-lane.mirakl.net/api');
  });

  it('opens an api-key seller credential with shop and locale', async () => {
    const a = await resolveAccess(
      await row({ role: 'seller', locale: 'en_US' }, {}, { authKind: 'api-key', shopId: 2001 }),
      keyring,
      { now: NOW },
    );
    expect(a.connection).toMatchObject({ role: 'seller', shopId: 2001, locale: 'en_US' });
    expect(a.connection.auth.kind).toBe('api-key');
  });

  it('builds an OAuth connection with the instance token url (default production)', async () => {
    const r = await row({}, {}, { authKind: 'oauth2', clientId: 'harbor-lane-client' });
    const a = await resolveAccess(r, keyring, { now: NOW });
    expect(a.connection.auth).toMatchObject({
      kind: 'oauth2',
      clientId: 'harbor-lane-client',
      tokenUrl: 'https://auth.mirakl.net/oauth/token',
    });
    const b = await resolveAccess(
      { ...r, instance: { ...r.instance, tokenUrl: 'https://auth-test.mirakl.net/oauth/token' } },
      keyring,
      { now: NOW },
    );
    expect(b.connection.auth).toMatchObject({ tokenUrl: 'https://auth-test.mirakl.net/oauth/token' });
  });

  it('refuses a credential sealed for another id', async () => {
    const r = await row();
    const other = await credential({ id: 'crd_BBBBBBBBBBBBBBBBBBBBBBBBBB' });
    const swapped = { ...r, credential: { ...other, id: 'crd_AAAAAAAAAAAAAAAAAAAAAAAAAA' } };
    await expect(resolveAccess(swapped, keyring, { now: NOW })).rejects.toThrow();
  });

  const refusals: Array<[string, () => Promise<AccessRow>, string]> = [
    ['stored without credential', () => row({}, {}, null), 'missing-credential'],
    ['role mismatch', () => row({}, {}, { role: 'seller', authKind: 'api-key' }), 'role-mismatch'],
    ['OAuth without client id', () => row({}, {}, { authKind: 'oauth2' }), 'invalid-connection'],
    [
      'OAuth for a seller',
      () => row({ role: 'seller' }, {}, { authKind: 'oauth2', clientId: 'x' }),
      'invalid-connection',
    ],
    ['grant of another workspace', () => row({}, { workspaceId: 'wsp_2' }), 'wrong-workspace'],
    ['grant of another user', () => row({}, { userId: 'usr_2' }), 'wrong-workspace'],
  ];
  it.each(refusals)('refuses: %s', async (_n, make, code) => {
    await expect(resolveAccess(await make(), keyring, { now: NOW })).rejects.toMatchObject({
      name: 'ResolveError',
      code,
    });
  });

  it('re-checks the token and the user against now', async () => {
    const r = await row();
    await expect(
      resolveAccess({ ...r, token: { ...r.token, revokedAt: 5 } }, keyring, { now: NOW }),
    ).rejects.toMatchObject({ code: 'token-not-live' });
    await expect(
      resolveAccess({ ...r, token: { ...r.token, expiresAt: NOW } }, keyring, { now: NOW }),
    ).rejects.toMatchObject({ code: 'token-not-live' });
    await expect(
      resolveAccess({ ...r, user: { ...r.user, disabledAt: 5 } }, keyring, { now: NOW }),
    ).rejects.toMatchObject({ code: 'user-disabled' });
  });
});

describe('resolveAccess: sealed secrets are bound to instance and role', () => {
  it('opens for its own instance and role', async () => {
    const r = await resolveAccess(await row(), keyring, { now: NOW });
    expect(r.connection.credentialId).toBe('crd_AAAAAAAAAAAAAAAAAAAAAAAAAA');
  });

  it('fails closed when the credential row is moved to another instance', async () => {
    const r = await row();
    const moved = { ...r, credential: { ...(r.credential as CredentialRecord), instanceId: 'ins_other' } };
    await expect(resolveAccess(moved, keyring, { now: NOW })).rejects.toMatchObject({ code: 'wrong-key' });
  });

  it('fails closed when the credential row changes role (workspace and credential kept consistent)', async () => {
    const r = await row({ role: 'seller' }, {}, {});
    const sealedAsOperator = await credential({ role: 'operator' });
    const swapped = {
      ...r,
      credential: { ...(r.credential as CredentialRecord), sealed: sealedAsOperator.sealed },
    };
    await expect(resolveAccess(swapped, keyring, { now: NOW })).rejects.toMatchObject({ code: 'wrong-key' });
  });
});

describe('resolveAccess: pass-through', () => {
  const key = 'shop-key-2001-9d8c7b6a5f4e3d2c';
  it('uses the caller key: api-key for sellers, bearer for operators, per-person credential id', async () => {
    const seller = await resolveAccess(
      await row({ mode: 'pass-through', role: 'seller' }, {}, null),
      keyring,
      { now: NOW, passThroughKey: passThroughSecret(key) },
    );
    expect(seller.passThrough).toBe(true);
    expect(seller.connection.auth.kind).toBe('api-key');
    expect(seller.connection.credentialId).toBe('pt:wsp_1:usr_1');
    const operator = await resolveAccess(await row({ mode: 'pass-through' }, {}, null), keyring, {
      now: NOW,
      passThroughKey: passThroughSecret(key),
    });
    expect(operator.connection.auth.kind).toBe('bearer');
    const other = await resolveAccess(await row({ mode: 'pass-through' }, {}, null), keyring, {
      now: NOW,
      passThroughKey: passThroughSecret(`${key}x`),
    });
    // Varying the key mints no new limiter key: the id is the person's, never derived from the key.
    expect(other.connection.credentialId).toBe(operator.connection.credentialId);
    expect(operator.connection.credentialId).not.toContain(key);
    expect(JSON.stringify(operator)).not.toContain(key);
  });

  it('never shows a hint of the key and needs the key', async () => {
    expect(passThroughSecret(key).hint()).toBe('…');
    expect(passThroughSecret(key).toString()).not.toContain(key);
    await expect(
      resolveAccess(await row({ mode: 'pass-through' }, {}, null), keyring, { now: NOW }),
    ).rejects.toMatchObject({ code: 'missing-pass-through-key' });
  });

  it('allows an operator allowlist and ignores a stored credential row', async () => {
    const a = await resolveAccess(await row({ mode: 'pass-through' }, { shopIds: [2001] }), keyring, {
      now: NOW,
      passThroughKey: new Secret(key),
    });
    expect(a.connection.shopAllowlist).toEqual([2001]);
    expect(a.connection.credentialId.startsWith('pt:')).toBe(true);
  });
});

describe('connectionNameFor', () => {
  it.each([
    ['harbor-lane', 'harbor-lane'],
    ['9lives', 'w-9lives'],
    ['a'.repeat(40), `w-${'a'.repeat(30)}`],
    ['9'.repeat(40), `w-${'9'.repeat(30)}`],
  ])('%s', (slug, name) => {
    expect(connectionNameFor(slug)).toBe(name);
  });
});

it('ResolveError is an Error', () => {
  expect(new ResolveError('invalid-connection', 'x')).toBeInstanceOf(Error);
});

describe('resolveAccess: personal workspaces (ADR-0022)', () => {
  // A personal workspace has no shared credential: the override clears the fixture's default one.
  const personal = { mode: 'personal' as const };
  const noShared = { ...personal, credentialId: undefined } as unknown as Partial<WorkspaceRecord>;
  const own = { userId: 'usr_1' };
  const withKey = { credentialId: 'crd_AAAAAAAAAAAAAAAAAAAAAAAAAA' };

  it('uses the grant holder’s own credential and keys limits by it', async () => {
    const access = await resolveAccess(await row(noShared, withKey, own), keyring, { now: NOW });
    expect(access.connection.credentialId).toBe('crd_AAAAAAAAAAAAAAAAAAAAAAAAAA');
    expect(access.passThrough).toBe(false);
  });

  it('says "no key yet" when the person has none, and refuses a key that is not theirs', async () => {
    await expect(resolveAccess(await row(noShared, {}, null), keyring, { now: NOW })).rejects.toMatchObject({
      code: 'missing-personal-key',
    });
    for (const credential of [{ userId: 'usr_2' }, {}]) {
      await expect(
        resolveAccess(await row(noShared, withKey, credential), keyring, {
          now: NOW,
        }),
      ).rejects.toMatchObject({ code: 'missing-personal-key' });
    }
    await expect(
      resolveAccess(await row(noShared, { credentialId: 'crd_BBBBBBBBBBBBBBBBBBBBBBBBBB' }, own), keyring, {
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: 'missing-personal-key' });
  });

  it('refuses a key of another instance or role, and a person’s key on a stored workspace', async () => {
    await expect(
      resolveAccess(await row(noShared, withKey, { ...own, instanceId: 'ins_2' }), keyring, { now: NOW }),
    ).rejects.toMatchObject({ code: 'invalid-connection' });
    await expect(
      resolveAccess(await row(noShared, withKey, { ...own, role: 'seller' }), keyring, { now: NOW }),
    ).rejects.toMatchObject({ code: 'role-mismatch' });
    await expect(resolveAccess(await row({}, {}, own), keyring, { now: NOW })).rejects.toBeInstanceOf(
      ResolveError,
    );
  });
});
