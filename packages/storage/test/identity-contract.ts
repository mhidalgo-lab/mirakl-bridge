// SPDX-License-Identifier: Apache-2.0
// Identities, sessions and the owner-from-setup-code batch (ADR-0022), on every adapter. Data is invented.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BOOTSTRAP_KEY, type NewAuditRecord, type Storage, StorageError } from '../src/index.ts';
import type { StorageHandle } from './contract.ts';

const T0 = 1_700_000_000_000;
const hex = (c: string): string => c.repeat(64);
const audit = (action: string, over: Partial<NewAuditRecord> = {}): NewAuditRecord => ({
  at: T0,
  kind: 'admin',
  action,
  outcome: 'ok',
  ...over,
});

async function conflict(p: Promise<unknown>): Promise<void> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(StorageError);
    expect((e as StorageError).code).toBe('conflict');
    return;
  }
  throw new Error('expected a conflict');
}

export function describeIdentityContract(name: string, make: () => Promise<StorageHandle>): void {
  describe(`identities and sessions: ${name}`, () => {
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

    const user = (email: string, role: 'owner' | 'admin' | 'member' = 'member') =>
      s.users.create({ name: `Person ${email}`, email, role }, T0);
    const bind = (userId: string, subject: string, provider: 'google' | 'github' = 'google') =>
      s.identities.bind({ userId, provider, subject, email: 'x@example.com' }, T0);
    const session = async (u: { id: string }, at = T0, secret = '1') => {
      const i = (await s.identities.byUser(u.id)) ?? (await bind(u.id, `sub-${u.id}`));
      return s.sessions.create(
        {
          userId: u.id,
          identityId: i.id,
          provider: i.provider,
          secretHash: hex(secret),
          authenticatedAt: at,
          expiresAt: at + 3_600_000,
        },
        at,
      );
    };
    const actions = async (): Promise<string[]> =>
      (await s.audit.list({ limit: 100 })).items.map((a) => a.action).reverse();

    describe('identities', () => {
      it('binds, finds by (provider, subject) and by user, and lists', async () => {
        const u = await user('ada@example.com');
        const i = await bind(u.id, 'sub-1');
        expect(i).toMatchObject({
          userId: u.id,
          provider: 'google',
          subject: 'sub-1',
          email: 'x@example.com',
        });
        expect(await s.identities.find('google', 'sub-1')).toEqual(i);
        expect(await s.identities.find('github', 'sub-1')).toBeUndefined();
        expect(await s.identities.byUser(u.id)).toEqual(i);
        expect(await s.identities.list(u.id)).toEqual([i]);
        expect(await s.identities.list('usr_none')).toEqual([]);
      });

      it('binds at most one identity per person and one person per identity', async () => {
        const a = await user('a@example.com');
        const b = await user('b@example.com');
        await bind(a.id, 'sub-a');
        await conflict(bind(a.id, 'sub-other')); // a has one already
        await conflict(bind(b.id, 'sub-a')); // taken by a
        expect(await s.identities.byUser(b.id)).toBeUndefined();
        expect((await bind(b.id, 'sub-a', 'github')).provider).toBe('github'); // same subject, other provider
      });

      it('writes the audit row with the bind and none for a refused bind', async () => {
        const a = await user('a@example.com');
        await s.identities.bind(
          { userId: a.id, provider: 'google', subject: 's', email: 'a@example.com' },
          T0,
          { audit: audit('identity.bind', { userId: a.id }) },
        );
        await conflict(
          s.identities.bind({ userId: a.id, provider: 'google', subject: 't', email: 'a@example.com' }, T0, {
            audit: audit('identity.bind', { userId: a.id }),
          }),
        );
        expect((await actions()).filter((x) => x === 'identity.bind')).toHaveLength(1);
      });

      it('does not bind a disabled or an unknown user', async () => {
        const a = await user('a@example.com');
        await s.users.update(a.id, { disabledAt: T0 });
        await conflict(bind(a.id, 'sub-a'));
        await expect(bind('usr_missing', 'sub-z')).rejects.toBeInstanceOf(StorageError);
      });

      it('two concurrent first sign-ins bind once', async () => {
        const a = await user('a@example.com');
        const results = await Promise.allSettled(
          Array.from({ length: 6 }, (_, n) => bind(a.id, `sub-${n % 2}`)),
        );
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(await s.identities.list(a.id)).toHaveLength(1);
        const same = await Promise.allSettled([
          bind((await user('b@example.com')).id, 'one'),
          bind((await user('c@example.com')).id, 'one'),
        ]);
        expect(same.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      });

      it('provisions a member with the identity in one batch, two audit rows', async () => {
        const out = await s.identities.provision(
          { name: 'New Person', email: 'New@Example.com', provider: 'github', subject: '42' },
          T0,
          { audit: { user: audit('user.provision'), bind: audit('identity.bind') } },
        );
        expect(out.user).toMatchObject({ role: 'member', email: 'new@example.com', name: 'New Person' });
        expect(out.identity).toMatchObject({ userId: out.user.id, provider: 'github', subject: '42' });
        expect(await actions()).toEqual(['user.provision', 'identity.bind']);
        const rows = (await s.audit.list({ limit: 10 })).items;
        expect(rows.every((r) => r.userId === out.user.id)).toBe(true);
      });

      it('provisions nothing when the email or the identity is taken', async () => {
        await user('taken@example.com');
        await conflict(
          s.identities.provision(
            { name: 'X', email: 'taken@example.com', provider: 'google', subject: 'q' },
            T0,
            { audit: { user: audit('user.provision'), bind: audit('identity.bind') } },
          ),
        );
        const a = await s.identities.provision(
          { name: 'A', email: 'a@example.com', provider: 'google', subject: 's1' },
          T0,
        );
        await conflict(
          s.identities.provision(
            { name: 'B', email: 'b@example.com', provider: 'google', subject: 's1' },
            T0,
          ),
        );
        expect(await s.users.byEmail('b@example.com')).toBeUndefined();
        expect(await s.users.count()).toBe(2);
        expect(a.identity.subject).toBe('s1');
        expect(await actions()).toEqual([]);
      });

      it('concurrent provisions of one identity make one person', async () => {
        const results = await Promise.allSettled(
          ['a', 'b', 'c', 'd'].map((n) =>
            s.identities.provision(
              { name: n, email: `${n}@example.com`, provider: 'google', subject: 'same' },
              T0,
            ),
          ),
        );
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(await s.users.count()).toBe(1);
      });

      it('unbinds: identity and sessions go together, with a row only when something went', async () => {
        const a = await user('a@example.com');
        await session(a);
        await session(a, T0 + 1, '2');
        expect(await s.sessions.countForUser(a.id)).toBe(2);
        expect(await s.identities.unbind(a.id, { audit: audit('identity.unbind') })).toBe(true);
        expect(await s.identities.byUser(a.id)).toBeUndefined();
        expect(await s.sessions.countForUser(a.id)).toBe(0);
        expect(await s.identities.unbind(a.id, { audit: audit('identity.unbind') })).toBe(false);
        expect(await actions()).toEqual(['identity.unbind']);
        await bind(a.id, 'sub-new'); // the next sign-in can bind again
      });

      it('records a sign-in', async () => {
        const a = await user('a@example.com');
        const i = await bind(a.id, 's');
        await s.identities.touchSignIn(i.id, T0 + 5, 'Changed@Example.com');
        expect(await s.identities.byUser(a.id)).toMatchObject({
          lastSignInAt: T0 + 5,
          email: 'changed@example.com',
        });
      });
    });

    describe('sessions', () => {
      it('creates a session that stores a hash and the times', async () => {
        const a = await user('a@example.com');
        const ses = await session(a, T0, 'a');
        expect(ses).toMatchObject({
          userId: a.id,
          provider: 'google',
          secretHash: hex('a'),
          createdAt: T0,
          authenticatedAt: T0,
          lastSeenAt: T0,
          expiresAt: T0 + 3_600_000,
        });
        expect(ses?.id).toMatch(/^ses_[a-z2-7]{26}$/);
        expect(await s.sessions.get(ses?.id ?? '')).toEqual(ses);
        expect(await s.sessions.get('ses_nope')).toBeUndefined();
      });

      it('refuses a malformed hash and a session for a disabled user or another user’s identity', async () => {
        const a = await user('a@example.com');
        const b = await user('b@example.com');
        const ia = await bind(a.id, 'sa');
        const base = {
          userId: a.id,
          identityId: ia.id,
          provider: 'google',
          secretHash: hex('1'),
          authenticatedAt: T0,
          expiresAt: T0 + 9,
        } as const;
        await expect(s.sessions.create({ ...base, secretHash: 'zz' }, T0)).rejects.toBeInstanceOf(
          StorageError,
        );
        expect(await s.sessions.create({ ...base, userId: b.id }, T0)).toBeUndefined();
        await s.users.update(a.id, { disabledAt: T0 });
        expect(await s.sessions.create(base, T0)).toBeUndefined();
        expect(await s.sessions.countForUser(a.id)).toBe(0);
      });

      it('keeps at most 20 per person: the oldest end in the same batch', async () => {
        const a = await user('a@example.com');
        const made = [];
        for (let n = 0; n < 23; n++) made.push(await session(a, T0 + n, String(n % 9)));
        expect(await s.sessions.countForUser(a.id)).toBe(20);
        for (const gone of made.slice(0, 3)) expect(await s.sessions.get(gone?.id ?? '')).toBeUndefined();
        for (const kept of made.slice(3)) expect(await s.sessions.get(kept?.id ?? '')).toBeDefined();
        // another person is unaffected
        const b = await user('b@example.com');
        await session(b);
        expect(await s.sessions.countForUser(b.id)).toBe(1);
        // the cap can be tightened by the caller, and the new session always stays
        const i = await s.identities.byUser(a.id);
        const fresh = await s.sessions.create(
          {
            userId: a.id,
            identityId: i?.id ?? '',
            provider: 'google',
            secretHash: hex('f'),
            authenticatedAt: T0,
            expiresAt: T0 + 9,
          },
          T0, // older than the others
          { maxPerUser: 2 },
        );
        expect(await s.sessions.countForUser(a.id)).toBe(2);
        expect(await s.sessions.get(fresh?.id ?? '')).toBeDefined();
      });

      it('ends every session of everyone at once, with the audit row written even when there is none', async () => {
        const a = await user('a@example.com', 'owner');
        const b = await user('b@example.com');
        const made = [await session(a), await session(a, T0, '2'), await session(b, T0, '3')];
        const row = { at: T0, kind: 'admin' as const, action: 'session.revoke-all', outcome: 'ok' as const };
        expect(await s.sessions.deleteAll({ audit: row })).toBe(3);
        for (const ses of made) expect(await s.sessions.get(ses?.id ?? '')).toBeUndefined();
        expect(await s.sessions.deleteAll({ audit: row })).toBe(0);
        expect((await actions()).filter((x) => x === 'session.revoke-all')).toHaveLength(2);
        // the people and their identities stay, and can sign in again
        expect(await session(b, T0, '4')).toBeDefined();
      });

      it('touches at most once a minute and never fails', async () => {
        const a = await user('a@example.com');
        const ses = await session(a);
        await s.sessions.touch(ses?.id ?? '', T0 + 30_000);
        expect((await s.sessions.get(ses?.id ?? ''))?.lastSeenAt).toBe(T0);
        await s.sessions.touch(ses?.id ?? '', T0 + 60_000);
        expect((await s.sessions.get(ses?.id ?? ''))?.lastSeenAt).toBe(T0 + 60_000);
        await s.sessions.touch(ses?.id ?? '', T0 + 90_000);
        expect((await s.sessions.get(ses?.id ?? ''))?.lastSeenAt).toBe(T0 + 60_000);
        await s.sessions.touch('ses_none', T0);
      });

      it('deletes one, or all of a person', async () => {
        const a = await user('a@example.com');
        const one = await session(a, T0, '1');
        const two = await session(a, T0 + 1, '2');
        expect(await s.sessions.delete(one?.id ?? '', { audit: audit('signout', { kind: 'auth' }) })).toBe(
          true,
        );
        expect(await s.sessions.delete(one?.id ?? '', { audit: audit('signout', { kind: 'auth' }) })).toBe(
          false,
        );
        expect(await s.sessions.get(two?.id ?? '')).toBeDefined();
        expect(await s.sessions.deleteForUser(a.id, { audit: audit('session.revoke') })).toBe(1);
        expect(await s.sessions.deleteForUser(a.id, { audit: audit('session.revoke') })).toBe(0);
        expect(await actions()).toEqual(['signout', 'session.revoke']);
      });

      it('purges expired and idle sessions in bounded batches, and nothing live', async () => {
        const a = await user('a@example.com');
        const expired = await session(a, T0, '1'); // expires T0 + 1h
        const idle = await session(a, T0 + 2 * 3_600_000, '2'); // seen at T0 + 2h
        const live = await session(a, T0 + 3 * 3_600_000, '3');
        const now = T0 + 3 * 3_600_000 + 10;
        expect(await s.sessions.purge(now, now - 30 * 60_000, 1)).toBe(1);
        expect(await s.sessions.purge(now, now - 30 * 60_000, 10)).toBe(1);
        expect(await s.sessions.purge(now, now - 30 * 60_000, 10)).toBe(0);
        expect(await s.sessions.get(expired?.id ?? '')).toBeUndefined();
        expect(await s.sessions.get(idle?.id ?? '')).toBeUndefined();
        expect(await s.sessions.get(live?.id ?? '')).toBeDefined();
        await expect(s.sessions.purge(now, now, 0)).rejects.toBeInstanceOf(StorageError);
      });
    });

    describe('changes to a person end their sessions', () => {
      it('disabling and demoting do; renaming and promoting do not', async () => {
        const owner = await user('o@example.com', 'owner');
        await user('o2@example.com', 'owner');
        const adm = await user('a@example.com', 'admin');
        const mem = await user('m@example.com');
        for (const u of [owner, adm, mem]) await session(u);
        await s.users.update(adm.id, { name: 'Renamed' });
        await s.users.update(mem.id, { role: 'admin' });
        expect(await s.sessions.countForUser(adm.id)).toBe(1);
        expect(await s.sessions.countForUser(mem.id)).toBe(1);
        await s.users.update(mem.id, { role: 'member' }); // demote
        expect(await s.sessions.countForUser(mem.id)).toBe(0);
        await session(mem);
        await s.users.update(mem.id, { disabledAt: T0 });
        expect(await s.sessions.countForUser(mem.id)).toBe(0);
        await s.users.update(owner.id, { role: 'admin' }, { keepOneOwner: true });
        expect(await s.sessions.countForUser(owner.id)).toBe(0);
        expect(await s.sessions.countForUser(adm.id)).toBe(1);
      });

      it('a refused demotion of the last owner leaves the sessions alone', async () => {
        const owner = await user('o@example.com', 'owner');
        await session(owner);
        await conflict(s.users.update(owner.id, { role: 'admin' }, { keepOneOwner: true }));
        await conflict(s.users.update(owner.id, { disabledAt: T0 }, { keepOneOwner: true }));
        await conflict(s.users.erase(owner.id, T0));
        expect(await s.sessions.countForUser(owner.id)).toBe(1);
        expect(await s.identities.byUser(owner.id)).toBeDefined();
      });

      it('erasing deletes the identity and the sessions', async () => {
        await user('o@example.com', 'owner');
        const mem = await user('m@example.com');
        await session(mem);
        await s.users.erase(mem.id, T0 + 1, { audit: audit('user.erase') });
        expect(await s.identities.byUser(mem.id)).toBeUndefined();
        expect(await s.sessions.countForUser(mem.id)).toBe(0);
        expect(await s.identities.find('google', `sub-${mem.id}`)).toBeUndefined();
      });
    });

    describe('the panel queries', () => {
      it('users.find searches by email prefix in email order, filters, and pages by keyset', async () => {
        for (const n of ['b', 'a', 'c']) await user(`${n}1@example.com`);
        await user('a2@example.com', 'admin');
        const off = await user('a3@example.com');
        await s.users.update(off.id, { disabledAt: T0 });
        await user('b%@example.com'); // LIKE wildcards in a prefix are plain characters
        const emails = async (q: Parameters<Storage['users']['find']>[0]) =>
          (await s.users.find(q)).items.map((u) => u.email);
        expect(await emails({ emailPrefix: 'a' })).toEqual([
          'a1@example.com',
          'a2@example.com',
          'a3@example.com',
        ]);
        expect(await emails({ emailPrefix: 'A2@' })).toEqual(['a2@example.com']);
        expect(await emails({ emailPrefix: 'a', role: 'admin' })).toEqual(['a2@example.com']);
        expect(await emails({ emailPrefix: 'a', disabled: true })).toEqual(['a3@example.com']);
        expect(await emails({ emailPrefix: 'a', disabled: false })).toEqual([
          'a1@example.com',
          'a2@example.com',
        ]);
        expect(await emails({ emailPrefix: 'b%' })).toEqual(['b%@example.com']);
        expect(await emails({ emailPrefix: '%' })).toEqual([]);
        expect(await emails({ emailPrefix: 'zz' })).toEqual([]);
        const one = await s.users.find({ emailPrefix: 'a', limit: 2 });
        expect(one.items.map((u) => u.email)).toEqual(['a1@example.com', 'a2@example.com']);
        expect(one.next).toBeDefined();
        const two = await s.users.find({
          emailPrefix: 'a',
          limit: 2,
          ...(one.next ? { after: one.next } : {}),
        });
        expect(two.items.map((u) => u.email)).toEqual(['a3@example.com']);
        expect(two.next).toBeUndefined();
        // no prefix: creation order like list, with the same filters; a cursor of the other list is refused
        expect((await s.users.find({ role: 'admin' })).items).toHaveLength(1);
        expect((await s.users.find({ disabled: false })).items).toHaveLength(5);
        const all = await s.users.find({ limit: 3 });
        expect(all.items).toHaveLength(3);
        await expect(s.users.find({ emailPrefix: 'a', after: all.next ?? '' })).rejects.toBeInstanceOf(
          StorageError,
        );
        for (const bad of ['', ' a', 'a'.repeat(65), 'é'])
          await expect(s.users.find({ emailPrefix: bad })).rejects.toBeInstanceOf(StorageError);
      });

      it('sessions.recentForUser lists one user newest first, up to the limit', async () => {
        const a = await user('a@example.com');
        const b = await user('b@example.com');
        const first = await session(a, T0, '1');
        const second = await session(a, T0 + 1000, '2');
        await session(b, T0, '3');
        expect((await s.sessions.recentForUser(a.id)).map((x) => x.id)).toEqual([second?.id, first?.id]);
        expect(await s.sessions.recentForUser(a.id, 1)).toHaveLength(1);
        expect(await s.sessions.recentForUser('usr_aaaaaaaaaaaaaaaaaaaaaaaaaa')).toEqual([]);
        await expect(s.sessions.recentForUser(a.id, 0)).rejects.toBeInstanceOf(StorageError);
      });
    });

    describe('the first owner by setup code and identity', () => {
      const code = hex('c');
      const claim = (
        over: Partial<Parameters<Storage['bootstrap']['claimWithIdentity']>[0]> = {},
        now = T0,
      ) =>
        s.bootstrap.claimWithIdentity(
          {
            hash: code,
            name: 'Ada',
            email: 'Ada@Example.com',
            provider: 'google',
            subject: 'sub-ada',
            ...over,
          },
          now,
        );

      it('makes the owner, binds the identity and spends the code, audit first', async () => {
        await s.bootstrap.issue(code, T0 + 60_000);
        const out = await claim({ requestId: 'req_1' });
        expect(out?.user).toMatchObject({ role: 'owner', email: 'ada@example.com', name: 'Ada' });
        expect(out?.identity).toMatchObject({ userId: out?.user.id, provider: 'google', subject: 'sub-ada' });
        expect(await s.settings.get(BOOTSTRAP_KEY)).toBeUndefined();
        expect(await actions()).toEqual(['setup.redeem', 'identity.bind']);
        const rows = [...(await s.audit.list({ limit: 10 })).items].reverse();
        expect(rows[0]).toMatchObject({
          kind: 'auth',
          outcome: 'ok',
          userId: out?.user.id,
          requestId: 'req_1',
        });
        expect(await claim()).toBeUndefined(); // spent
      });

      it('writes nothing for a wrong, expired or already-used code, or when an owner exists', async () => {
        await s.bootstrap.issue(code, T0 + 60_000);
        expect(await claim({ hash: hex('d') })).toBeUndefined();
        expect(await claim({}, T0 + 60_000)).toBeUndefined();
        expect(await s.users.count()).toBe(0);
        await user('o@example.com', 'owner');
        expect(await claim()).toBeUndefined();
        expect(await s.users.count()).toBe(1);
        expect(await actions()).toEqual([]);
        expect(await s.settings.get(BOOTSTRAP_KEY)).toBeDefined();
      });

      it('leaves the code usable when the email or identity is taken', async () => {
        await s.bootstrap.issue(code, T0 + 60_000);
        await user('ada@example.com'); // a member with that address
        await conflict(claim());
        expect(await s.users.count('owner')).toBe(0);
        expect(await s.settings.get(BOOTSTRAP_KEY)).toBeDefined();
        expect(await claim({ email: 'other@example.com' })).toBeDefined();
      });

      it('of several concurrent redemptions makes one owner', async () => {
        await s.bootstrap.issue(code, T0 + 60_000);
        const results = await Promise.allSettled(
          ['a', 'b', 'c', 'd', 'e'].map((n) => claim({ email: `${n}@example.com`, subject: `sub-${n}` })),
        );
        const won = results.filter((r) => r.status === 'fulfilled' && r.value !== undefined);
        expect(won).toHaveLength(1);
        expect(await s.users.count('owner')).toBe(1);
        expect(await s.users.count()).toBe(1);
        expect((await actions()).filter((a) => a === 'setup.redeem')).toHaveLength(1);
      });
    });
  });
}
