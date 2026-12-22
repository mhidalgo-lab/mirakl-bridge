// SPDX-License-Identifier: Apache-2.0
// The storage contract suite: every adapter runs it (`describeStorageContract`). It covers each method of `Storage`,
// uniqueness, cascades, paging, audit atomicity, `access()` refusals and the shared limits. Data is invented
// (a marketplace called "Harbor Lane Market").

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type AccessRow,
  type CredentialRecord,
  type InstanceRecord,
  type NewAuditRecord,
  newId,
  type SealedSecret,
  type Storage,
  StorageError,
  type UserRecord,
  type WorkspaceRecord,
} from '../src/index.ts';
import { describeAuditSearchContract } from './audit-search-contract.ts';
import { describeConfigApplyContract } from './config-apply-contract.ts';
import { describeIdentityContract } from './identity-contract.ts';
import { describeOAuthContract } from './oauth-contract.ts';
import { describePendingWritesContract } from './pending-writes-contract.ts';
import { describeQuotaContract } from './quotas-contract.ts';
import { describeTasksContract } from './tasks-contract.ts';

export interface StorageHandle {
  readonly storage: Storage;
  readonly cleanup?: () => Promise<void>;
}

const T0 = 1_700_000_000_000;
const sealed = (kv = 1): SealedSecret => ({
  v: 1,
  kv,
  dk: 'ZGF0YWtleQ',
  iv: 'aXZpdml2',
  ct: 'Y2lwaGVydGV4dA',
});
const hex = (n: number): string => n.toString(16).padStart(64, '0');
const audit = (over: Partial<NewAuditRecord> = {}): NewAuditRecord => ({
  at: T0,
  kind: 'admin',
  action: 'test.action',
  outcome: 'ok',
  ...over,
});
const plain = { customerData: false, accounting: false } as const;

async function rejects(p: Promise<unknown>, code: StorageError['code']): Promise<StorageError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(StorageError);
    expect((e as StorageError).code).toBe(code);
    return e as StorageError;
  }
  throw new Error(`expected StorageError(${code}), but the call succeeded`);
}

export function describeStorageContract(name: string, make: () => Promise<StorageHandle>): void {
  describe(`storage contract: ${name}`, () => {
    let s: Storage;
    let cleanup: (() => Promise<void>) | undefined;

    beforeEach(async () => {
      const h = await make();
      s = h.storage;
      cleanup = h.cleanup;
      await s.migrate();
    });
    afterEach(async () => {
      await s.close();
      await cleanup?.();
    });

    // ------------------------------------------------------------------------------------------------ builders
    const mkUser = (email: string, role: UserRecord['role'] = 'member', at = T0): Promise<UserRecord> =>
      s.users.create({ name: `Person ${email}`, email, role }, at);
    const mkInstance = (n = 'harbor', at = T0): Promise<InstanceRecord> =>
      s.instances.create({ name: n, apiBase: `https://${n}.example.test/api` }, at);
    const mkCred = (instanceId: string, n = 'ops', kv = 1): Promise<CredentialRecord> =>
      s.credentials.create(
        {
          id: newId('crd'),
          instanceId,
          name: n,
          role: 'operator',
          authKind: 'api-key',
          sealed: sealed(kv),
          hint: 'abcd',
        },
        T0,
      );
    const mkWorkspace = (
      instanceId: string,
      slug: string,
      credentialId?: string,
      over: Partial<Omit<WorkspaceRecord, 'id' | 'createdAt'>> = {},
    ): Promise<WorkspaceRecord> =>
      s.workspaces.create(
        {
          slug,
          name: `Workspace ${slug}`,
          mode: credentialId ? 'stored' : 'pass-through',
          instanceId,
          ...(credentialId ? { credentialId } : {}),
          role: 'operator',
          groups: ['orders', 'offers'],
          ...plain,
          ...over,
        },
        T0,
      );
    const mkGrant = (
      workspaceId: string,
      userId: string,
      over: { groups?: string[]; shopIds?: number[] } = {},
    ) => s.grants.create({ workspaceId, userId, groups: [], ...plain, ...over }, T0);
    /** A full chain: user, instance, credential, workspace, grant and a device token of hash `hex(1)`. */
    async function chain(): Promise<{
      user: UserRecord;
      inst: InstanceRecord;
      cred: CredentialRecord;
      ws: WorkspaceRecord;
      grantId: string;
      tokenId: string;
    }> {
      const user = await mkUser('ada@harbor.test');
      const inst = await mkInstance();
      const cred = await mkCred(inst.id);
      const ws = await mkWorkspace(inst.id, 'harbor-ops', cred.id);
      const grant = await s.grants.create(
        { workspaceId: ws.id, userId: user.id, groups: ['orders'], customerData: true, accounting: false },
        T0,
      );
      const tok = await s.tokens.create(
        { kind: 'device', userId: user.id, workspaceId: ws.id, name: 'laptop', hash: hex(1) },
        T0,
      );
      return { user, inst, cred, ws, grantId: grant.id, tokenId: tok.id };
    }

    // ------------------------------------------------------------------------------------------------ migrations
    describe('schema', () => {
      it('is migrated, idempotent and reports its version', async () => {
        const v = await s.schemaVersion();
        expect(v).toBeGreaterThanOrEqual(1);
        expect(await s.migrate()).toEqual({ from: v, to: v });
      });
    });

    // ------------------------------------------------------------------------------------------------ users
    describe('users', () => {
      it('creates, reads, lower-cases the email and counts', async () => {
        const u = await s.users.create({ name: 'Ada Harbor', email: 'Ada@Harbor.Test', role: 'owner' }, T0);
        expect(u).toMatchObject({
          name: 'Ada Harbor',
          email: 'ada@harbor.test',
          role: 'owner',
          createdAt: T0,
        });
        expect(u.id).toMatch(/^usr_[a-z2-7]{26}$/);
        expect('disabledAt' in u).toBe(false);
        expect(await s.users.get(u.id)).toEqual(u);
        expect(await s.users.byEmail('ADA@harbor.test')).toEqual(u);
        expect(await s.users.get('usr_nope')).toBeUndefined();
        expect(await s.users.byEmail('nobody@harbor.test')).toBeUndefined();
        await mkUser('bo@harbor.test');
        expect(await s.users.count()).toBe(2);
        expect(await s.users.count('owner')).toBe(1);
        expect(await s.users.count('admin')).toBe(0);
      });

      it('refuses a duplicate email, case-insensitively, without echoing it', async () => {
        await mkUser('ada@harbor.test');
        const e = await rejects(mkUser('ADA@harbor.test'), 'conflict');
        expect(e.message).toContain('users.email');
        expect(e.message).not.toContain('ada@harbor.test');
      });

      it('validates input', async () => {
        await rejects(s.users.create({ name: '', email: 'a@b.test', role: 'member' }, T0), 'invalid');
        await rejects(s.users.create({ name: 'A', email: 'not-an-email', role: 'member' }, T0), 'invalid');
        await rejects(
          s.users.create({ name: 'A', email: 'a@b.test', role: 'root' as 'owner' }, T0),
          'invalid',
        );
      });

      it('updates name, role and disabledAt (null clears it)', async () => {
        const u = await mkUser('ada@harbor.test');
        const a = await s.users.update(u.id, { name: 'Ada B', role: 'admin', disabledAt: T0 + 5 });
        expect(a).toMatchObject({ name: 'Ada B', role: 'admin', disabledAt: T0 + 5 });
        const b = await s.users.update(u.id, { disabledAt: null });
        expect('disabledAt' in b).toBe(false);
        expect(await s.users.update(u.id, {})).toEqual(b);
        await rejects(s.users.update('usr_nope', { name: 'X' }), 'not-found');
      });
    });

    // ------------------------------------------------------------------------------------------------ instances
    describe('instances', () => {
      it('creates, reads, enforces unique names and validates the label', async () => {
        const i = await s.instances.create(
          {
            name: 'harbor',
            apiBase: 'https://harbor.example.test/api',
            tokenUrl: 'https://auth.example.test/t',
          },
          T0,
        );
        expect(i).toMatchObject({ name: 'harbor', tokenUrl: 'https://auth.example.test/t', createdAt: T0 });
        expect(await s.instances.byName('harbor')).toEqual(i);
        expect(await s.instances.get(i.id)).toEqual(i);
        expect(await s.instances.byName('other')).toBeUndefined();
        await rejects(mkInstance('harbor'), 'conflict');
        await rejects(s.instances.create({ name: 'Bad Name', apiBase: 'https://x.test/api' }, T0), 'invalid');
        expect('tokenUrl' in (await mkInstance('plain'))).toBe(false);
      });

      it('refuses to delete while a credential or a workspace uses it', async () => {
        const i = await mkInstance();
        const c = await mkCred(i.id);
        await rejects(s.instances.delete(i.id), 'conflict');
        await s.credentials.delete(c.id);
        await mkWorkspace(i.id, 'passthrough');
        await rejects(s.instances.delete(i.id), 'conflict');
        const free = await mkInstance('free');
        await s.instances.delete(free.id);
        expect(await s.instances.get(free.id)).toBeUndefined();
        await rejects(s.instances.delete(free.id), 'not-found');
      });
    });

    // ------------------------------------------------------------------------------------------------ credentials
    describe('credentials', () => {
      it('lists only the shared credentials with listShared and pages them by keyset', async () => {
        const inst = await mkInstance();
        const other = await mkInstance('quay');
        const owner = await mkUser('o@example.com', 'owner');
        for (const n of ['one', 'two', 'three']) await mkCred(inst.id, n);
        await s.credentials.create(
          {
            id: newId('crd'),
            instanceId: inst.id,
            name: 'mine',
            role: 'seller',
            authKind: 'api-key',
            sealed: sealed(),
            hint: 'wxyz',
            userId: owner.id,
          },
          T0,
        );
        await mkCred(other.id, 'elsewhere');
        const first = await s.credentials.listShared({ limit: 2 });
        expect(first.items).toHaveLength(2);
        expect(first.next).toBeDefined();
        const rest = await s.credentials.listShared({ limit: 2, after: first.next as string });
        const names = [...first.items, ...rest.items].map((c) => c.name);
        expect(names).not.toContain('mine');
        expect(names).toContain('elsewhere');
        expect([...first.items, ...rest.items].every((c) => c.userId === undefined)).toBe(true);
        const onlyOther = await s.credentials.listShared({ instanceId: other.id });
        expect(onlyOther.items.map((c) => c.name)).toEqual(['elsewhere']);
        expect((await s.credentials.list({ limit: 100 })).items.map((c) => c.name)).toContain('mine');
      });

      it('reads several users at once with getMany', async () => {
        const a = await mkUser('a@example.com');
        const b = await mkUser('b@example.com');
        expect(
          (await s.users.getMany([a.id, b.id, a.id, 'usr_unknownunknownunknownunkn']))
            .map((u) => u.email)
            .sort(),
        ).toEqual(['a@example.com', 'b@example.com']);
        expect(await s.users.getMany([])).toEqual([]);
      });

      it('stores the sealed secret as given and keeps one name per instance', async () => {
        const i = await mkInstance();
        const c = await s.credentials.create(
          {
            id: newId('crd'),
            instanceId: i.id,
            name: 'seller-a',
            role: 'seller',
            authKind: 'oauth2',
            clientId: 'client-1',
            sealed: sealed(),
            hint: 'wxyz',
            shopId: 2001,
            validation: { checkedAt: T0, status: 'ok', detectedRole: 'seller', shopId: 2001 },
          },
          T0,
        );
        expect(c).toMatchObject({
          role: 'seller',
          authKind: 'oauth2',
          clientId: 'client-1',
          shopId: 2001,
          hint: 'wxyz',
        });
        expect(c.sealed).toEqual(sealed());
        expect(c.validation).toMatchObject({ status: 'ok', shopId: 2001 });
        expect(await s.credentials.get(c.id)).toEqual(c);
        await rejects(mkCred(i.id, 'seller-a'), 'conflict');
        const other = await mkInstance('second');
        await mkCred(other.id, 'seller-a'); // the same label on another instance is fine
        await rejects(mkCred('ins_missing', 'x'), 'not-found');
      });

      it('replaces the sealed secret and records validation', async () => {
        const i = await mkInstance();
        const c = await mkCred(i.id);
        await s.credentials.updateSealed(c.id, sealed(2), {
          hint: 'new1',
          validation: { checkedAt: T0 + 1, status: 'failed', errorCode: 'MB_AUTH' },
        });
        const after = await s.credentials.get(c.id);
        expect(after?.sealed.kv).toBe(2);
        expect(after).toMatchObject({ hint: 'new1', validation: { status: 'failed', errorCode: 'MB_AUTH' } });
        await s.credentials.setValidation(c.id, { checkedAt: T0 + 2, status: 'unknown' });
        expect((await s.credentials.get(c.id))?.validation?.status).toBe('unknown');
        await rejects(s.credentials.updateSealed('crd_missing', sealed()), 'not-found');
        await rejects(
          s.credentials.setValidation('crd_missing', { checkedAt: T0, status: 'ok' }),
          'not-found',
        );
      });

      it('lists by instance and pages credentials not wrapped with a key version', async () => {
        const a = await mkInstance('a-inst');
        const b = await mkInstance('b-inst');
        const c1 = await mkCred(a.id, 'one', 1);
        await mkCred(a.id, 'two', 2);
        const c3 = await mkCred(b.id, 'three', 1);
        expect((await s.credentials.list({ instanceId: a.id })).items).toHaveLength(2);
        expect((await s.credentials.list()).items).toHaveLength(3);
        const old: string[] = [];
        let after: string | undefined;
        do {
          const p = await s.credentials.listNotWrappedWith(2, { limit: 1, ...(after ? { after } : {}) });
          old.push(...p.items.map((c) => c.id));
          after = p.next;
        } while (after);
        expect(old.sort()).toEqual([c1.id, c3.id].sort());
        expect((await s.credentials.listNotWrappedWith(7)).items).toHaveLength(3);
        await s.credentials.updateSealed(c1.id, sealed(2));
        expect((await s.credentials.listNotWrappedWith(2)).items.map((c) => c.id)).toEqual([c3.id]);
      });

      it('refuses to delete while a workspace uses it', async () => {
        const { cred, ws } = await chain();
        await rejects(s.credentials.delete(cred.id), 'conflict');
        await s.workspaces.delete(ws.id, T0);
        await s.credentials.delete(cred.id);
        expect(await s.credentials.get(cred.id)).toBeUndefined();
        await rejects(s.credentials.delete(cred.id), 'not-found');
      });
    });

    // ------------------------------------------------------------------------------------------------ workspaces
    describe('workspaces', () => {
      it('creates both modes, with unique slugs', async () => {
        const i = await mkInstance();
        const c = await mkCred(i.id);
        const stored = await mkWorkspace(i.id, 'stored-one', c.id, { locale: 'en_GB', customerData: true });
        expect(stored).toMatchObject({
          mode: 'stored',
          credentialId: c.id,
          locale: 'en_GB',
          customerData: true,
        });
        expect(stored.groups).toEqual(['orders', 'offers']);
        const pt = await mkWorkspace(i.id, 'pass-one');
        expect(pt.mode).toBe('pass-through');
        expect('credentialId' in pt).toBe(false);
        expect(await s.workspaces.bySlug('stored-one')).toEqual(stored);
        expect(await s.workspaces.get(pt.id)).toEqual(pt);
        expect(await s.workspaces.bySlug('missing')).toBeUndefined();
        const e = await rejects(mkWorkspace(i.id, 'stored-one'), 'conflict');
        expect(e.message).toContain('workspaces.slug');
      });

      it('validates slug, mode and parents', async () => {
        const i = await mkInstance();
        const c = await mkCred(i.id);
        await rejects(mkWorkspace(i.id, 'Bad_Slug'), 'invalid');
        await rejects(mkWorkspace(i.id, '-x'), 'invalid');
        await rejects(mkWorkspace(i.id, 'ok-slug', c.id, { mode: 'pass-through' }), 'invalid');
        await rejects(mkWorkspace(i.id, 'ok-slug', undefined, { mode: 'stored' }), 'invalid');
        await rejects(mkWorkspace('ins_missing', 'ok-slug'), 'not-found');
        await rejects(mkWorkspace(i.id, 'ok-slug', 'crd_missing'), 'not-found');
        const other = await mkInstance('other');
        await rejects(mkWorkspace(other.id, 'ok-slug', c.id), 'invalid'); // credential of another instance
      });

      it('updates its switches and groups', async () => {
        const i = await mkInstance();
        const w = await mkWorkspace(i.id, 'pass-one');
        const u = await s.workspaces.update(w.id, {
          name: 'Renamed',
          groups: ['orders'],
          accounting: true,
          locale: 'fr_FR',
        });
        expect(u).toMatchObject({
          name: 'Renamed',
          groups: ['orders'],
          accounting: true,
          locale: 'fr_FR',
          customerData: false,
        });
        await rejects(s.workspaces.update('wsp_missing', { name: 'x' }), 'not-found');
      });

      it('deletes with its grants and revokes its device tokens in one go', async () => {
        const { user, ws, grantId, tokenId } = await chain();
        const admin = await s.tokens.create({ kind: 'admin', userId: user.id, name: 'ci', hash: hex(2) }, T0);
        await s.workspaces.delete(ws.id, T0 + 10, {
          audit: audit({ action: 'workspace.delete', targetId: ws.id }),
        });
        expect(await s.workspaces.get(ws.id)).toBeUndefined();
        expect(await s.grants.get(grantId)).toBeUndefined();
        expect((await s.tokens.get(tokenId))?.revokedAt).toBe(T0 + 10);
        expect((await s.tokens.get(admin.id))?.revokedAt).toBeUndefined();
        expect((await s.audit.list()).items.map((a) => a.action)).toEqual(['workspace.delete']);
        await rejects(s.workspaces.delete(ws.id, T0), 'not-found');
      });
    });

    // ------------------------------------------------------------------------------------------------ grants
    describe('grants', () => {
      it('creates once per user and workspace and keeps shop allowlists', async () => {
        const { user, ws } = await chain();
        const other = await mkUser('bo@harbor.test');
        const g = await s.grants.create(
          {
            workspaceId: ws.id,
            userId: other.id,
            groups: ['orders'],
            customerData: false,
            accounting: true,
            shopIds: [3, 1, 2],
          },
          T0,
        );
        expect(g).toMatchObject({ shopIds: [3, 1, 2], accounting: true });
        const e = await rejects(mkGrant(ws.id, user.id), 'conflict');
        expect(e.message).toContain('grants.');
        await rejects(mkGrant(ws.id, other.id, { shopIds: [] }), 'invalid');
        await rejects(mkGrant('wsp_missing', other.id), 'not-found');
        await rejects(mkGrant(ws.id, 'usr_missing'), 'not-found');
      });

      it('lists by workspace and by user', async () => {
        const { user, ws, inst } = await chain();
        const ws2 = await mkWorkspace(inst.id, 'second');
        await mkGrant(ws2.id, user.id);
        expect((await s.grants.list({ userId: user.id })).items).toHaveLength(2);
        expect((await s.grants.list({ workspaceId: ws.id })).items).toHaveLength(1);
        expect((await s.grants.list({ workspaceId: ws.id, userId: 'usr_other' })).items).toHaveLength(0);
      });

      it('updates, and clears shopIds with null', async () => {
        const { grantId } = await chain();
        const a = await s.grants.update(grantId, {
          groups: ['orders', 'offers'],
          accounting: true,
          shopIds: [7],
        });
        expect(a).toMatchObject({ groups: ['orders', 'offers'], accounting: true, shopIds: [7] });
        const b = await s.grants.update(grantId, { shopIds: null });
        expect('shopIds' in b).toBe(false);
        await rejects(s.grants.update(grantId, { shopIds: [] }), 'invalid');
        await rejects(s.grants.update('grt_missing', {}), 'not-found');
      });

      it("deleting a grant revokes that user's device tokens for the workspace only", async () => {
        const { user, ws, inst, grantId, tokenId } = await chain();
        const ws2 = await mkWorkspace(inst.id, 'second');
        await mkGrant(ws2.id, user.id);
        const t2 = await s.tokens.create(
          { kind: 'device', userId: user.id, workspaceId: ws2.id, name: 'x', hash: hex(3) },
          T0,
        );
        const bo = await mkUser('bo@harbor.test');
        await mkGrant(ws.id, bo.id);
        const t3 = await s.tokens.create(
          { kind: 'device', userId: bo.id, workspaceId: ws.id, name: 'y', hash: hex(4) },
          T0,
        );
        await s.grants.delete(grantId, T0 + 9);
        expect(await s.grants.get(grantId)).toBeUndefined();
        expect((await s.tokens.get(tokenId))?.revokedAt).toBe(T0 + 9);
        expect((await s.tokens.get(t2.id))?.revokedAt).toBeUndefined();
        expect((await s.tokens.get(t3.id))?.revokedAt).toBeUndefined();
        await rejects(s.grants.delete(grantId, T0), 'not-found');
      });
    });

    // ------------------------------------------------------------------------------------------------ tokens
    describe('tokens', () => {
      it('creates, finds by hash (unique), counts live, revokes and touches', async () => {
        const { user, ws, tokenId } = await chain();
        const t = await s.tokens.get(tokenId);
        expect(t).toMatchObject({ kind: 'device', name: 'laptop', hash: hex(1), workspaceId: ws.id });
        expect(await s.tokens.byHash(hex(1))).toEqual(t);
        expect(await s.tokens.byHash(hex(99))).toBeUndefined();
        await rejects(
          s.tokens.create(
            { kind: 'device', userId: user.id, workspaceId: ws.id, name: 'dup', hash: hex(1) },
            T0,
          ),
          'conflict',
        );
        await s.tokens.create(
          {
            kind: 'device',
            userId: user.id,
            workspaceId: ws.id,
            name: 'old',
            hash: hex(5),
            expiresAt: T0 + 100,
          },
          T0,
        );
        expect(await s.tokens.countLive(user.id, 'device', T0 + 50)).toBe(2);
        expect(await s.tokens.countLive(user.id, 'device', T0 + 100)).toBe(1); // expiry is exclusive
        expect(await s.tokens.countLive(user.id, 'admin', T0)).toBe(0);
        await s.tokens.revoke(tokenId, T0 + 20);
        expect(await s.tokens.countLive(user.id, 'device', T0 + 50)).toBe(1);
        await s.tokens.revoke(tokenId, T0 + 30); // idempotent: keeps the first time
        expect((await s.tokens.get(tokenId))?.revokedAt).toBe(T0 + 20);
        await rejects(s.tokens.revoke('tkn_missing', T0), 'not-found');
        await s.tokens.touch(tokenId, T0 + 60_000);
        await s.tokens.touch(tokenId, T0 + 1_000); // never moves backwards
        expect((await s.tokens.get(tokenId))?.lastUsedAt).toBe(T0 + 60_000);
        await s.tokens.touch('tkn_missing', T0); // never throws
      });

      it('requires a workspace for device tokens and none for admin tokens', async () => {
        const { user, ws } = await chain();
        await rejects(
          s.tokens.create({ kind: 'device', userId: user.id, name: 'a', hash: hex(6) }, T0),
          'invalid',
        );
        await rejects(
          s.tokens.create(
            { kind: 'admin', userId: user.id, workspaceId: ws.id, name: 'a', hash: hex(6) },
            T0,
          ),
          'invalid',
        );
        await rejects(
          s.tokens.create(
            { kind: 'device', userId: user.id, workspaceId: 'wsp_missing', name: 'a', hash: hex(6) },
            T0,
          ),
          'not-found',
        );
        await rejects(
          s.tokens.create({ kind: 'admin', userId: 'usr_missing', name: 'a', hash: hex(6) }, T0),
          'not-found',
        );
        await rejects(
          s.tokens.create({ kind: 'admin', userId: user.id, name: 'a', hash: 'not-a-hash' }, T0),
          'invalid',
        );
      });

      it('lists with filters', async () => {
        const { user, ws } = await chain();
        await s.tokens.create({ kind: 'admin', userId: user.id, name: 'ci', hash: hex(7) }, T0);
        expect((await s.tokens.list()).items).toHaveLength(2);
        expect((await s.tokens.list({ kind: 'admin' })).items).toHaveLength(1);
        expect((await s.tokens.list({ workspaceId: ws.id })).items).toHaveLength(1);
        expect((await s.tokens.list({ userId: user.id, kind: 'device' })).items).toHaveLength(1);
      });
    });

    // ------------------------------------------------------------------------------------------------ settings
    describe('settings', () => {
      it('gets, sets and overwrites', async () => {
        expect(await s.settings.get('audit.retentionDays')).toBeUndefined();
        await s.settings.set('audit.retentionDays', '90');
        await s.settings.set('audit.retentionDays', '30', {
          audit: audit({ action: 'settings.set', targetId: 'audit.retentionDays' }),
        });
        expect(await s.settings.get('audit.retentionDays')).toBe('30');
        expect((await s.audit.list()).items).toHaveLength(1);
      });
    });

    // ------------------------------------------------------------------------------------------------ bootstrap code
    describe('bootstrap code', () => {
      const h1 = 'a'.repeat(64);
      const h2 = 'b'.repeat(64);

      it('is consumed once, only while live, with its audit row in the same batch', async () => {
        await s.bootstrap.issue(h1, T0 + 1000);
        expect(await s.bootstrap.consume(h2, T0)).toBe(false); // wrong hash
        expect(await s.bootstrap.consume(h1, T0 + 1000)).toBe(false); // expired at its expiry
        expect(await s.audit.list()).toMatchObject({ items: [] });
        expect(await s.bootstrap.consume(h1, T0, { audit: audit({ action: 'bootstrap.consume' }) })).toBe(
          true,
        );
        expect(await s.bootstrap.consume(h1, T0)).toBe(false); // spent
        expect((await s.audit.list()).items.map((r) => r.action)).toEqual(['bootstrap.consume']);
      });

      it('writes no audit row when the code is refused, and refuses once an owner exists', async () => {
        await s.bootstrap.issue(h1, T0 + 1000);
        expect(await s.bootstrap.consume(h2, T0, { audit: audit({ action: 'bootstrap.consume' }) })).toBe(
          false,
        );
        expect((await s.audit.list()).items).toHaveLength(0);
        await mkUser('owner@harbor-lane.example', 'owner');
        expect(await s.bootstrap.consume(h1, T0)).toBe(false);
        expect(await s.bootstrap.purge(T0)).toBe(true); // a code left behind an existing owner goes
        expect(await s.settings.get('bootstrap.code')).toBeUndefined();
      });

      it('issues a new code over an old one and refuses a malformed hash', async () => {
        await s.bootstrap.issue(h1, T0 + 1000);
        await s.bootstrap.issue(h2, T0 + 1000);
        expect(await s.bootstrap.consume(h1, T0)).toBe(false);
        expect(await s.bootstrap.consume(h2, T0)).toBe(true);
        await rejects(s.bootstrap.issue('xyz', T0), 'invalid');
        expect(await s.bootstrap.consume('xyz', T0)).toBe(false);
      });
    });

    // ------------------------------------------------------------------------------------------------ audit
    describe('audit', () => {
      it('appends with a rising seq and lists newest first with filters', async () => {
        const { user, ws } = await chain();
        const a = await s.audit.append(
          audit({
            kind: 'tool',
            action: 'search_orders',
            userId: user.id,
            workspaceId: ws.id,
            argNames: ['state', 'limit'],
            upstreamRequests: 2,
            durationMs: 31,
            requestId: 'req-1',
            passThrough: false,
            at: T0 + 1,
          }),
        );
        const b = await s.audit.append(
          audit({
            kind: 'auth',
            action: 'token.refused',
            outcome: 'refused',
            errorCode: 'MB_UNAUTHENTICATED',
            at: T0 + 2,
          }),
        );
        expect(b.seq).toBeGreaterThan(a.seq);
        const all = await s.audit.list();
        expect(all.items.map((r) => r.seq)).toEqual([b.seq, a.seq]);
        expect(all.items[1]).toEqual(a);
        expect(all.items[0]).toEqual(b);
        expect('userId' in (all.items[0] ?? {})).toBe(false);
        expect((await s.audit.list({ workspaceId: ws.id })).items.map((r) => r.seq)).toEqual([a.seq]);
        expect((await s.audit.list({ userId: user.id })).items).toHaveLength(1);
        expect((await s.audit.list({ since: T0 + 2 })).items.map((r) => r.seq)).toEqual([b.seq]);
      });

      it('purges old rows, at most max per call', async () => {
        for (let i = 0; i < 5; i++) await s.audit.append(audit({ at: T0 + i }));
        expect(await s.audit.purge(T0 + 3, 2)).toBe(2);
        expect(await s.audit.purge(T0 + 3, 10)).toBe(1);
        expect(await s.audit.purge(T0 + 3, 10)).toBe(0);
        expect((await s.audit.list()).items.map((r) => r.at)).toEqual([T0 + 4, T0 + 3]);
        await rejects(s.audit.purge(T0, 0), 'invalid');
      });

      it('refuses a malformed row', async () => {
        await rejects(s.audit.append(audit({ kind: 'bogus' as 'tool' })), 'invalid');
      });
    });

    // ------------------------------------------------------------------------------------------------ audit atomicity
    describe('mutation audit', () => {
      it('writes the audit row with the mutation and fills targetId for creates', async () => {
        const u = await s.users.create({ name: 'Ada', email: 'ada@harbor.test', role: 'owner' }, T0, {
          audit: audit({ action: 'user.create', userId: 'usr_actor' }),
        });
        const rows = (await s.audit.list()).items;
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ action: 'user.create', targetId: u.id, userId: 'usr_actor' });
        const kept = await s.users.create({ name: 'Bo', email: 'bo@harbor.test', role: 'member' }, T0, {
          audit: audit({ action: 'user.create', targetId: 'explicit' }),
        });
        expect((await s.audit.list()).items[0]?.targetId).toBe('explicit');
        expect(kept.id).not.toBe('explicit');
      });

      it('writes nothing, audit row included, when the mutation fails', async () => {
        await mkUser('ada@harbor.test');
        await rejects(
          s.users.create({ name: 'Dup', email: 'ada@harbor.test', role: 'member' }, T0, {
            audit: audit({ action: 'user.create' }),
          }),
          'conflict',
        );
        expect((await s.audit.list()).items).toHaveLength(0);
        expect(await s.users.count()).toBe(1);
        const i = await mkInstance();
        await mkCred(i.id);
        await rejects(s.instances.delete(i.id, { audit: audit({ action: 'instance.delete' }) }), 'conflict');
        expect((await s.audit.list()).items).toHaveLength(0);
      });

      it('writes no mutation when the audit row cannot be written', async () => {
        const bad = audit({ kind: 'bogus' as 'tool' });
        await rejects(
          s.users.create({ name: 'Ada', email: 'ada@harbor.test', role: 'member' }, T0, { audit: bad }),
          'invalid',
        );
        expect(await s.users.count()).toBe(0);
        const u = await mkUser('bo@harbor.test');
        await rejects(s.users.update(u.id, { name: 'Changed' }, { audit: bad }), 'invalid');
        expect((await s.users.get(u.id))?.name).toBe('Person bo@harbor.test');
        const { ws, grantId, tokenId } = await chain();
        await rejects(s.grants.delete(grantId, T0 + 1, { audit: bad }), 'invalid');
        expect(await s.grants.get(grantId)).toBeDefined();
        expect((await s.tokens.get(tokenId))?.revokedAt).toBeUndefined();
        await rejects(s.workspaces.delete(ws.id, T0 + 1, { audit: bad }), 'invalid');
        expect(await s.workspaces.get(ws.id)).toBeDefined();
        expect((await s.tokens.get(tokenId))?.revokedAt).toBeUndefined();
        await rejects(s.settings.set('k', 'v', { audit: bad }), 'invalid');
        expect(await s.settings.get('k')).toBeUndefined();
        await rejects(s.tokens.revoke(tokenId, T0 + 1, { audit: bad }), 'invalid');
        expect((await s.tokens.get(tokenId))?.revokedAt).toBeUndefined();
      });

      it('audits every kind of mutation', async () => {
        const o = (action: string): { audit: NewAuditRecord } => ({ audit: audit({ action }) });
        const u = await s.users.create(
          { name: 'A', email: 'a@harbor.test', role: 'member' },
          T0,
          o('user.create'),
        );
        await s.users.update(u.id, { name: 'B' }, o('user.update'));
        const i = await s.instances.create(
          { name: 'harbor', apiBase: 'https://h.example.test/api' },
          T0,
          o('instance.create'),
        );
        const cid = newId('crd');
        await s.credentials.create(
          {
            id: cid,
            instanceId: i.id,
            name: 'ops',
            role: 'operator',
            authKind: 'api-key',
            sealed: sealed(),
            hint: 'abcd',
          },
          T0,
          o('credential.create'),
        );
        await s.credentials.updateSealed(cid, sealed(2), undefined, o('credential.rotate'));
        const w = await s.workspaces.create(
          {
            slug: 'w1',
            name: 'W',
            mode: 'stored',
            instanceId: i.id,
            credentialId: cid,
            role: 'operator',
            groups: [],
            ...plain,
          },
          T0,
          o('workspace.create'),
        );
        await s.workspaces.update(w.id, { name: 'W2' }, o('workspace.update'));
        const g = await s.grants.create(
          { workspaceId: w.id, userId: u.id, groups: [], ...plain },
          T0,
          o('grant.create'),
        );
        await s.grants.update(g.id, { accounting: true }, o('grant.update'));
        const t = await s.tokens.create(
          { kind: 'device', userId: u.id, workspaceId: w.id, name: 't', hash: hex(1) },
          T0,
          o('token.create'),
        );
        await s.tokens.revoke(t.id, T0, o('token.revoke'));
        await s.grants.delete(g.id, T0, o('grant.delete'));
        await s.workspaces.delete(w.id, T0, o('workspace.delete'));
        await s.credentials.delete(cid, o('credential.delete'));
        await s.instances.delete(i.id, o('instance.delete'));
        const rows = (await s.audit.list({ limit: 100 })).items.toReversed();
        expect(rows.map((r) => r.action)).toEqual([
          'user.create',
          'user.update',
          'instance.create',
          'credential.create',
          'credential.rotate',
          'workspace.create',
          'workspace.update',
          'grant.create',
          'grant.update',
          'token.create',
          'token.revoke',
          'grant.delete',
          'workspace.delete',
          'credential.delete',
          'instance.delete',
        ]);
        expect(rows[0]?.targetId).toBe(u.id);
        expect(rows[2]?.targetId).toBe(i.id);
        expect(rows[3]?.targetId).toBe(cid);
        expect(rows[1]?.targetId).toBeUndefined(); // only creates are filled in
      });
    });

    // ------------------------------------------------------------------------------------------------ paging
    describe('paging', () => {
      it('walks lists in stable, gap-free, duplicate-free keyset pages', async () => {
        // Equal timestamps exercise the id tie-break.
        const made: string[] = [];
        for (let n = 0; n < 7; n++)
          made.push((await mkUser(`u${n}@harbor.test`, 'member', T0 + (n < 4 ? 0 : n))).id);
        for (const limit of [1, 2, 3, 7, 50]) {
          const seen: string[] = [];
          let after: string | undefined;
          let pages = 0;
          do {
            const p = await s.users.list({ limit, ...(after ? { after } : {}) });
            expect(p.items.length).toBeLessThanOrEqual(limit);
            seen.push(...p.items.map((u) => u.id));
            after = p.next;
            pages++;
          } while (after);
          expect(new Set(seen).size).toBe(7);
          expect(seen.slice().sort()).toEqual(made.slice().sort());
          expect(pages).toBe(Math.ceil(7 / limit));
        }
        const first = await s.users.list({ limit: 3 });
        expect(await s.users.list({ limit: 3 })).toEqual(first);
        expect((await s.users.list({ limit: 7 })).next).toBeUndefined();
        expect((await s.users.list()).items).toHaveLength(7); // default limit
      });

      it('is not disturbed by inserts behind the cursor', async () => {
        for (let n = 0; n < 4; n++) await mkUser(`u${n}@harbor.test`, 'member', T0 + 10 + n);
        const p1 = await s.users.list({ limit: 2 });
        await mkUser('early@harbor.test', 'member', T0); // sorts before the cursor
        const p2 = await s.users.list({ limit: 2, ...(p1.next ? { after: p1.next } : {}) });
        expect(p2.items.map((u) => u.email)).toEqual(['u2@harbor.test', 'u3@harbor.test']);
      });

      it('pages audit rows newest first by seq', async () => {
        const seqs: number[] = [];
        for (let n = 0; n < 5; n++) seqs.push((await s.audit.append(audit({ at: T0 }))).seq);
        const seen: number[] = [];
        let after: string | undefined;
        do {
          const p = await s.audit.list({ limit: 2, ...(after ? { after } : {}) });
          seen.push(...p.items.map((r) => r.seq));
          after = p.next;
        } while (after);
        expect(seen).toEqual(seqs.slice().reverse());
      });

      it('pages every other list too', async () => {
        const i = await mkInstance('i0');
        await mkInstance('i1');
        await mkInstance('i2');
        expect((await s.instances.list({ limit: 2 })).next).toBeDefined();
        const c = await mkCred(i.id, 'c0');
        await mkCred(i.id, 'c1');
        expect((await s.credentials.list({ limit: 1 })).next).toBeDefined();
        const w0 = await mkWorkspace(i.id, 'w0', c.id);
        await mkWorkspace(i.id, 'w1');
        expect((await s.workspaces.list({ limit: 1 })).next).toBeDefined();
        const u0 = await mkUser('a@harbor.test');
        const u1 = await mkUser('b@harbor.test');
        await mkGrant(w0.id, u0.id);
        await mkGrant(w0.id, u1.id);
        expect((await s.grants.list({ limit: 1 })).next).toBeDefined();
        await s.tokens.create({ kind: 'admin', userId: u0.id, name: 'a', hash: hex(1) }, T0);
        await s.tokens.create({ kind: 'admin', userId: u0.id, name: 'b', hash: hex(2) }, T0);
        expect((await s.tokens.list({ limit: 1 })).next).toBeDefined();
      });

      it('refuses bad cursors and limits with a message that does not echo them', async () => {
        await mkUser('a@harbor.test');
        const garbage = [
          'garbage!!',
          '',
          'e30', // {}
          'WyJ1c3IiXQ', // ["usr"]
          'WyJ1c3IiLCJ4IiwxXQ', // ["usr","x",1]: wrong types
          btoa(JSON.stringify(['ins', 1, 'x'])).replaceAll('=', ''), // another list's tag
          'A'.repeat(600),
        ];
        for (const after of garbage) {
          const e = await rejects(s.users.list({ after }), 'invalid');
          if (after) expect(e.message).not.toContain(after);
        }
        await rejects(s.audit.list({ after: 'nope' }), 'invalid');
        await rejects(s.credentials.listNotWrappedWith(1, { after: 'nope' }), 'invalid');
        await mkUser('b@harbor.test');
        const real = (await s.users.list({ limit: 1 })).next as string;
        await rejects(s.instances.list({ after: real }), 'invalid'); // a user cursor on the instance list
        for (const limit of [0, -1, 101, 1.5, Number.NaN]) await rejects(s.users.list({ limit }), 'invalid');
        expect((await s.users.list({ limit: 100 })).items).toHaveLength(2);
      });
    });

    // ------------------------------------------------------------------------------------------------ access
    describe('access()', () => {
      const get = (hash = hex(1), slug = 'harbor-ops', now = T0 + 1): Promise<AccessRow | undefined> =>
        s.access(hash, slug, now);

      it('returns the whole effective-permission row in one call', async () => {
        const { user, inst, cred, ws, grantId, tokenId } = await chain();
        const row = await get();
        expect(row).toBeDefined();
        expect(row?.token.id).toBe(tokenId);
        expect(row?.user).toEqual(user);
        expect(row?.workspace).toEqual(ws);
        expect(row?.instance).toEqual(inst);
        expect(row?.credential).toEqual(cred);
        expect(row?.grant).toMatchObject({
          id: grantId,
          groups: ['orders'],
          customerData: true,
          accounting: false,
        });
        expect(row?.credential?.sealed).toEqual(sealed());
      });

      it('has no credential for a pass-through workspace', async () => {
        const { user, inst } = await chain();
        const pt = await mkWorkspace(inst.id, 'byok');
        await mkGrant(pt.id, user.id);
        await s.tokens.create(
          { kind: 'device', userId: user.id, workspaceId: pt.id, name: 'b', hash: hex(8) },
          T0,
        );
        const row = await get(hex(8), 'byok');
        expect(row?.workspace.mode).toBe('pass-through');
        expect(row && 'credential' in row).toBe(false);
      });

      it('refuses an unknown token, an unknown slug and a token for another workspace', async () => {
        const { user, inst } = await chain();
        expect(await get(hex(404))).toBeUndefined();
        expect(await get(hex(1), 'no-such')).toBeUndefined();
        const other = await mkWorkspace(inst.id, 'other-ws');
        await mkGrant(other.id, user.id);
        expect(await get(hex(1), 'other-ws')).toBeUndefined(); // the token is bound to harbor-ops
      });

      it('refuses revoked, expired and admin tokens', async () => {
        const { user, ws, tokenId } = await chain();
        await s.tokens.create(
          {
            kind: 'device',
            userId: user.id,
            workspaceId: ws.id,
            name: 'e',
            hash: hex(9),
            expiresAt: T0 + 100,
          },
          T0,
        );
        expect(await get(hex(9), 'harbor-ops', T0 + 99)).toBeDefined();
        expect(await get(hex(9), 'harbor-ops', T0 + 100)).toBeUndefined();
        await s.tokens.create({ kind: 'admin', userId: user.id, name: 'a', hash: hex(10) }, T0);
        expect(await get(hex(10))).toBeUndefined();
        await s.tokens.revoke(tokenId, T0 + 5);
        expect(await get()).toBeUndefined();
      });

      it('refuses a disabled user and a user without a grant', async () => {
        const { user, ws, grantId } = await chain();
        await s.users.update(user.id, { disabledAt: T0 });
        expect(await get()).toBeUndefined();
        await s.users.update(user.id, { disabledAt: null });
        expect(await get()).toBeDefined();
        await s.grants.delete(grantId, T0 + 2);
        expect(await get()).toBeUndefined();
        const bo = await mkUser('bo@harbor.test');
        await s.tokens.create(
          { kind: 'device', userId: bo.id, workspaceId: ws.id, name: 'x', hash: hex(11) },
          T0,
        );
        expect(await get(hex(11))).toBeUndefined(); // no grant for bo
      });
    });

    // ------------------------------------------------------------------------------------------------ limits
    describe('limits', () => {
      it('counts hits in a fixed window and resets when it ends', async () => {
        const r = [];
        for (let n = 0; n < 4; n++) r.push(await s.limits.hit('k', 3, 1000, T0 + n));
        expect(r.map((x) => x.allowed)).toEqual([true, true, true, false]);
        expect(r.map((x) => x.count)).toEqual([1, 2, 3, 3]);
        expect(r.every((x) => x.resetAt === T0 + 1000)).toBe(true);
        expect((await s.limits.hit('other', 3, 1000, T0)).count).toBe(1); // keys are independent
        expect(await s.limits.hit('k', 3, 1000, T0 + 1000)).toEqual({
          allowed: true,
          count: 1,
          resetAt: T0 + 2000,
        });
        await rejects(s.limits.hit('k', 0, 1000, T0), 'invalid');
        await rejects(s.limits.hit('k', 1, 0, T0), 'invalid');
      });

      it('is atomic under concurrent hits', async () => {
        const res = await Promise.all(Array.from({ length: 20 }, () => s.limits.hit('burst', 5, 60_000, T0)));
        expect(res.filter((x) => x.allowed)).toHaveLength(5);
      });

      it('holds at most max leases, frees them on release and expires crashed holders', async () => {
        const a = await s.limits.acquire('c', 2, 1000, T0);
        const b = await s.limits.acquire('c', 2, 1000, T0 + 1);
        expect(a).toMatchObject({ acquired: true, held: 1 });
        expect(b).toMatchObject({ acquired: true, held: 2 });
        expect(a.leaseId).not.toBe(b.leaseId);
        expect(await s.limits.acquire('c', 2, 1000, T0 + 2)).toEqual({ acquired: false, held: 2 });
        expect(await s.limits.acquire('d', 2, 1000, T0 + 2)).toMatchObject({ acquired: true, held: 1 }); // other key
        await s.limits.release('c', a.leaseId as string);
        expect(await s.limits.acquire('c', 2, 1000, T0 + 3)).toMatchObject({ acquired: true, held: 2 });
        await s.limits.release('c', 'lse_unknown'); // no-op
        // b (from T0+1) expires at T0+1001; the lease from T0+3 lives until T0+1003.
        expect(await s.limits.acquire('c', 2, 1000, T0 + 1001)).toMatchObject({ acquired: true, held: 2 });
        expect(await s.limits.acquire('c', 2, 1000, T0 + 5000)).toMatchObject({ acquired: true, held: 1 });
        await rejects(s.limits.acquire('c', 0, 1000, T0), 'invalid');
      });

      it('never over-grants leases under concurrency', async () => {
        const res = await Promise.all(
          Array.from({ length: 12 }, () => s.limits.acquire('race', 3, 60_000, T0)),
        );
        expect(res.filter((x) => x.acquired)).toHaveLength(3);
      });

      it('moves the back-off only later', async () => {
        expect(await s.limits.backoffUntil('b', T0)).toBeUndefined();
        await s.limits.setBackoff('b', T0 + 500);
        await s.limits.setBackoff('b', T0 + 200); // earlier: ignored
        expect(await s.limits.backoffUntil('b', T0)).toBe(T0 + 500);
        await s.limits.setBackoff('b', T0 + 900);
        expect(await s.limits.backoffUntil('b', T0)).toBe(T0 + 900);
        expect(await s.limits.backoffUntil('b', T0 + 900)).toBeUndefined(); // over
        expect(await s.limits.backoffUntil('other', T0)).toBeUndefined();
      });
    });

    // ------------------------------------------------------------------------------------------------ atomic guards
    describe('compare-and-set, caps and erase', () => {
      it('writes a sealed secret only while the stored one is the expected one', async () => {
        const i = await mkInstance();
        const c = await mkCred(i.id);
        const newer = { ...sealed(2), ct: 'bmV3ZXI' };
        expect(await s.credentials.updateSealed(c.id, newer, undefined, { expect: c.sealed })).toBe(true);
        // A holder of the old value must not put it back over the newer one.
        const stale = { ...sealed(3), ct: 'c3RhbGU' };
        const o = { audit: audit({ action: 'credential.rotate' }), expect: c.sealed };
        expect(await s.credentials.updateSealed(c.id, stale, undefined, o)).toBe(false);
        expect((await s.credentials.get(c.id))?.sealed).toEqual(newer);
        expect((await s.audit.list()).items.filter((r) => r.action === 'credential.rotate')).toHaveLength(0);
        // setValidation has the same guard and leaves the sealed value alone.
        const v = { checkedAt: T0 + 9, status: 'ok' as const };
        expect(await s.credentials.setValidation(c.id, v, { expect: c.sealed })).toBe(false);
        expect(await s.credentials.setValidation(c.id, v, { expect: newer })).toBe(true);
        expect(await s.credentials.get(c.id)).toMatchObject({ sealed: newer, validation: v });
        await rejects(s.credentials.setValidation('crd_missing', v, { expect: newer }), 'not-found');
      });

      it('caps live tokens in the insert itself', async () => {
        const { user, ws } = await chain(); // one live device token already
        const mk = (n: number, maxLive?: number) =>
          s.tokens.create(
            { kind: 'device', userId: user.id, workspaceId: ws.id, name: `t${n}`, hash: hex(100 + n) },
            T0,
            { audit: audit({ action: 'token.create' }), ...(maxLive === undefined ? {} : { maxLive }) },
          );
        await mk(1, 3);
        await mk(2, 3);
        await rejects(mk(3, 3), 'conflict');
        expect(await s.tokens.countLive(user.id, 'device', T0)).toBe(3);
        expect((await s.audit.list()).items.filter((r) => r.action === 'token.create')).toHaveLength(2);
        const burst = await Promise.allSettled(Array.from({ length: 8 }, (_, n) => mk(10 + n, 5)));
        expect(burst.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
        expect(await s.tokens.countLive(user.id, 'device', T0)).toBe(5);
        // Another kind has its own count.
        await s.users.update(user.id, { role: 'admin' });
        await s.tokens.create({ kind: 'admin', userId: user.id, name: 'a', hash: hex(200) }, T0, {
          maxLive: 1,
        });
      });

      it('keeps one enabled owner when asked, in the same statement', async () => {
        const a = await mkUser('a@harbor.test', 'owner');
        const b = await mkUser('b@harbor.test', 'owner');
        const keep = { keepOneOwner: true };
        const demote = (id: string) => s.users.update(id, { role: 'admin' }, keep);
        const results = await Promise.allSettled([demote(a.id), demote(b.id)]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
        expect((rejected.reason as StorageError).code).toBe('conflict');
        expect(await s.users.count('owner')).toBe(1);
        const last = (await s.users.list()).items.find((u) => u.role === 'owner') as UserRecord;
        await rejects(s.users.update(last.id, { disabledAt: T0 }, keep), 'conflict');
        await rejects(
          s.users.update(last.id, { role: 'member' }, { ...keep, audit: audit({ action: 'user.update' }) }),
          'conflict',
        );
        expect((await s.audit.list()).items.filter((r) => r.action === 'user.update')).toHaveLength(0);
        // Renaming the last owner is fine; so is the same change without the option.
        await s.users.update(last.id, { name: 'Renamed' }, keep);
        await s.users.update(last.id, { disabledAt: T0 });
      });

      it('erases a user: tokens revoked, grants gone, name and email blanked, owner guard held', async () => {
        const { user, ws, tokenId } = await chain();
        const other = await mkUser('other@harbor.test');
        await mkGrant(ws.id, other.id);
        const erased = await s.users.erase(user.id, T0 + 5, { audit: audit({ action: 'user.erase' }) });
        expect(erased).toMatchObject({
          id: user.id,
          name: '(erased)',
          email: `erased-${user.id}@invalid`,
          disabledAt: T0 + 5,
        });
        expect((await s.tokens.get(tokenId))?.revokedAt).toBe(T0 + 5);
        expect((await s.grants.list({ userId: user.id })).items).toHaveLength(0);
        expect((await s.grants.list({ userId: other.id })).items).toHaveLength(1);
        expect(await s.users.byEmail('ada@harbor.test')).toBeUndefined();
        expect((await s.audit.list()).items.some((r) => r.action === 'user.erase')).toBe(true);
        await rejects(s.users.erase('usr_missing', T0), 'not-found');

        const only = await mkUser('boss@harbor.test', 'owner');
        const tok = await s.tokens.create({ kind: 'admin', userId: only.id, name: 'a', hash: hex(77) }, T0);
        await rejects(s.users.erase(only.id, T0 + 6), 'conflict');
        expect((await s.users.get(only.id))?.name).not.toBe('(erased)');
        expect((await s.tokens.get(tok.id))?.revokedAt).toBeUndefined();
        const second = await mkUser('second@harbor.test', 'owner');
        await s.users.erase(only.id, T0 + 7);
        await rejects(s.users.erase(second.id, T0 + 8), 'conflict');
      });

      it('puts the workspace id on the audit row of a workspace create', async () => {
        const i = await mkInstance();
        const w = await s.workspaces.create(
          {
            slug: 'audited',
            name: 'Audited',
            mode: 'pass-through',
            instanceId: i.id,
            role: 'operator',
            groups: ['orders'],
            ...plain,
          },
          T0,
          { audit: audit({ action: 'workspace.create' }) },
        );
        const row = (await s.audit.list({ workspaceId: w.id })).items[0];
        expect(row).toMatchObject({ action: 'workspace.create', targetId: w.id, workspaceId: w.id });
      });

      it('purges only expired windows, leases and back-offs, in bounded batches', async () => {
        await s.limits.hit('w-old', 5, 1000, T0);
        await s.limits.hit('w-live', 5, 60_000, T0);
        await s.limits.acquire('l', 5, 1000, T0);
        await s.limits.acquire('l', 5, 100_000, T0);
        await s.limits.setBackoff('b-old', T0 + 500);
        await s.limits.setBackoff('b-live', T0 + 90_000);
        const now = T0 + 2000;
        expect(await s.limits.purge(now, 1)).toBe(3); // one of each kind per call
        expect(await s.limits.purge(now, 10)).toBe(0);
        expect(await s.limits.hit('w-live', 5, 60_000, now)).toMatchObject({ count: 2 });
        expect(await s.limits.backoffUntil('b-live', now)).toBe(T0 + 90_000);
        expect(await s.limits.acquire('l', 2, 1000, now)).toMatchObject({ acquired: true, held: 2 }); // the live lease stayed
        await rejects(s.limits.purge(now, 0), 'invalid');
      });
    });
  });
  describeIdentityContract(name, make);
  describeAuditSearchContract(name, make);
  describeOAuthContract(name, make);
  describePendingWritesContract(name, make);
  describeQuotaContract(name, make);
  describeConfigApplyContract(name, make);
  describeTasksContract(name, make);
}
