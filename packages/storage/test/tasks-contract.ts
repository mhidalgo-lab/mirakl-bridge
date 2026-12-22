// SPDX-License-Identifier: Apache-2.0
// Task records (ADR-0030), run by every adapter: ownership, compare-and-swap, leases, access checks, caps and expiry.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NewAuditRecord, SealedSecret, Storage, TaskOwner, TaskRecord } from '../src/index.ts';
import type { StorageHandle } from './contract.ts';

const T0 = 1_700_000_000_000;
const sealed: SealedSecret = { v: 1, kv: 1, dk: 'ZGF0YWtleQ', iv: 'aXZpdml2', ct: 'Y2lwaGVydGV4dA' };
const CAPS = { running: 2, stored: 4 };
const audit = (action: string): NewAuditRecord => ({ at: T0, kind: 'tool', action, outcome: 'ok' });
const LAPSED = { message: 'lost', audit: (r: TaskRecord) => audit(`tasks.lost.${r.tool}`) };

export function describeTasksContract(name: string, make: () => Promise<StorageHandle>): void {
  describe(`task records: ${name}`, () => {
    let s: Storage;
    let cleanup: (() => Promise<void>) | undefined;
    let owner: TaskOwner;
    let n = 0;
    const credentials = new Map<string, string>();
    /** What the process doing the work holds: the credential of the owner's workspace as the task started. */
    const used = () => ({ id: credentials.get('harbor') as string, ct: sealed.ct });
    const beat = (i: number, now: number, lease: number, ended = 'ended', message?: string) =>
      s.tasks.beat(id(i), now, lease, used(), ended, message);
    const completed = () =>
      ({ status: 'completed', statusMessage: 'Finished.', result: sealed, credential: used() }) as const;

    beforeEach(async () => {
      const h = await make();
      s = h.storage;
      cleanup = h.cleanup;
      await s.migrate();
      owner = await seedOwner('ada@example.test', 'harbor');
    });
    afterEach(async () => {
      await s.close();
      await cleanup?.();
    });

    async function seedOwner(email: string, slug: string): Promise<TaskOwner> {
      const user = await s.users.create({ name: email, email, role: 'member' }, T0);
      const instance = await s.instances.create(
        { name: slug, apiBase: `https://${slug}.example.test/api` },
        T0,
      );
      const credential = await s.credentials.create(
        {
          id: `crd_${slug}`,
          instanceId: instance.id,
          name: slug,
          role: 'seller',
          authKind: 'api-key',
          sealed,
          hint: '…abcd',
        },
        T0,
      );
      credentials.set(slug, credential.id);
      const ws = await s.workspaces.create(
        {
          slug,
          name: slug,
          mode: 'stored',
          instanceId: instance.id,
          credentialId: credential.id,
          role: 'seller',
          groups: ['core'],
          customerData: false,
          accounting: false,
        },
        T0,
      );
      const grant = await s.grants.create(
        { workspaceId: ws.id, userId: user.id, groups: ['core'], customerData: false, accounting: false },
        T0,
      );
      const token = await s.tokens.create(
        {
          kind: 'device',
          userId: user.id,
          workspaceId: ws.id,
          name: 'laptop',
          hash: String(++n).padStart(64, '0'),
          expiresAt: T0 + 86_400_000,
        },
        T0,
      );
      return { userId: user.id, tokenId: token.id, workspaceId: ws.id, grantId: grant.id, scope: 'scope-a' };
    }

    const id = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const create = (i: number, o: TaskOwner = owner, now = T0) =>
      s.tasks.create(
        {
          ...o,
          id: id(i),
          tool: 'list_offers',
          statusMessage: 'Started.',
          expiresAt: now + 600_000,
          leaseExpiresAt: now + 15_000,
        },
        now,
        CAPS,
        audit('tasks.create.list_offers'),
      );
    const get = (i: number, o: TaskOwner = owner, now = T0) => s.tasks.get(id(i), o, now, LAPSED);
    const actions = async () => (await s.audit.list({ limit: 100 })).items.map((r) => r.action).sort();

    it('creates with its audit row and is readable only by its owner', async () => {
      expect(await create(1)).toBe('created');
      expect((await get(1))?.status).toBe('working');
      expect(await actions()).toEqual(['tasks.create.list_offers']);
      const other = await seedOwner('bo@example.test', 'pier');
      for (const foreign of [
        { ...owner, userId: other.userId },
        { ...owner, tokenId: other.tokenId },
        { ...owner, workspaceId: other.workspaceId },
        { ...owner, grantId: other.grantId },
        { ...owner, scope: 'scope-b' },
      ]) {
        expect(await get(1, foreign)).toBeUndefined();
        expect(await s.tasks.cancel(id(1), foreign, T0, 'x', () => audit('tasks.cancel.x'))).toBe('missing');
      }
      expect((await get(1))?.status).toBe('working');
    });

    it('of a cancel and a completion, and of two completions, exactly one wins', async () => {
      await create(1);
      await create(2);
      const done = completed();
      const [cancelled, finished] = await Promise.all([
        s.tasks.cancel(id(1), owner, T0, 'Cancelled.', () => audit('tasks.cancel.list_offers')),
        s.tasks.finish(id(1), done, T0),
      ]);
      expect([cancelled === 'cancelled', finished].filter(Boolean)).toHaveLength(1);
      expect((await get(1))?.status).toBe(finished ? 'completed' : 'cancelled');

      const both = await Promise.all([
        s.tasks.finish(id(2), done, T0),
        s.tasks.finish(id(2), { status: 'failed', statusMessage: 'late' }, T0),
      ]);
      expect(both.filter(Boolean)).toHaveLength(1);
      // Terminal states are final, and a cancel of one writes no audit row.
      const before = await actions();
      const state = (await get(2))?.status;
      expect(await s.tasks.cancel(id(2), owner, T0, 'x', () => audit('tasks.cancel.again'))).toBe('terminal');
      expect(await s.tasks.finish(id(2), done, T0)).toBe(false);
      expect(await beat(2, T0, T0 + 15_000)).toBe('settled');
      expect((await get(2))?.status).toBe(state);
      expect(await actions()).toEqual(before);
    });

    it('reports a lapsed lease as failed, once, and refuses a late completion', async () => {
      await create(1);
      expect(await beat(1, T0 + 10_000, T0 + 25_000, 'ended', 'Reading.')).toBe('running');
      expect((await get(1, owner, T0 + 20_000))?.statusMessage).toBe('Reading.');
      expect(await beat(1, T0 + 30_000, T0 + 45_000)).toBe('settled');
      expect(await s.tasks.finish(id(1), completed(), T0 + 30_000)).toBe(false);
      const [a, b] = await Promise.all([get(1, owner, T0 + 30_000), get(1, owner, T0 + 30_000)]);
      expect([a?.status, b?.status]).toEqual(['failed', 'failed']);
      expect((await actions()).filter((x) => x === 'tasks.lost.list_offers')).toHaveLength(1);
    });

    it.each(['token', 'grant', 'user'] as const)('ends the task when the %s goes away', async (what) => {
      await create(1);
      if (what === 'token') await s.tokens.revoke(owner.tokenId, T0);
      if (what === 'grant') await s.grants.delete(owner.grantId, T0);
      if (what === 'user') await s.users.update(owner.userId, { disabledAt: T0 });
      expect(await s.tasks.finish(id(1), completed(), T0)).toBe(false);
      expect(await beat(1, T0, T0 + 15_000, 'Access ended.')).toBe('access-ended');
      expect((await get(1))?.status).toBe('failed');
      expect((await get(1))?.result).toBeUndefined();
    });

    it('ends the task when its credential gets another secret, not when the key is only re-wrapped', async () => {
      await create(1);
      const { id: credentialId } = used();
      await s.credentials.updateSealed(credentialId, { ...sealed, kv: 2, dk: 'cmV3cmFwcGVk' });
      expect(await beat(1, T0, T0 + 15_000)).toBe('running');
      await s.credentials.updateSealed(credentialId, { ...sealed, ct: 'b3RoZXI' });
      expect(await s.tasks.finish(id(1), completed(), T0)).toBe(false);
      expect(await beat(1, T0, T0 + 15_000, 'Access ended.')).toBe('access-ended');
      expect((await get(1))?.status).toBe('failed');
    });

    it('deletes the records of an erased person and of a deleted workspace, and no others', async () => {
      const bo = await seedOwner('bo@example.test', 'pier');
      const cy = await seedOwner('cy@example.test', 'quay');
      await create(1);
      await create(2, bo);
      await create(3, cy);
      await s.users.erase(owner.userId, T0);
      expect(await get(1)).toBeUndefined();
      await s.workspaces.delete(bo.workspaceId, T0);
      expect(await get(2, bo)).toBeUndefined();
      expect((await get(3, cy))?.status).toBe('working');
      // Gone from the table, not only hidden: the purge of everything expired finds the last one alone.
      expect(await s.tasks.purge(T0 + 600_000, 10)).toBe(1);
    });

    it('caps running and stored tasks per person, atomically', async () => {
      const made = await Promise.all([create(1), create(2), create(3)]);
      expect(made.filter((x) => x === 'created')).toHaveLength(2);
      expect(made).toContain('running-cap');
      const bo = await seedOwner('bo@example.test', 'pier');
      expect(await create(10, bo)).toBe('created');
      // A dead process's tasks do not count as running.
      expect(await create(4, owner, T0 + 20_000)).toBe('created');
      expect(await create(5, owner, T0 + 20_000)).toBe('created');
      expect(await create(6, owner, T0 + 40_000)).toBe('stored-cap');
    });

    it('does not count the rows of a task itself as tool calls in the usage report', async () => {
      await create(1);
      await s.audit.append(audit('list_offers'));
      const report = await s.audit.usage({ from: T0 - 1, to: T0 + 1 });
      expect(report.totals.calls).toBe(1);
    });

    it('expires and purges', async () => {
      await create(1);
      await s.tasks.finish(id(1), completed(), T0);
      expect((await get(1, owner, T0 + 599_999))?.result).toEqual(sealed);
      expect(await get(1, owner, T0 + 600_000)).toBeUndefined();
      expect(await s.tasks.purge(T0 + 600_000, 10)).toBe(1);
      expect(await s.tasks.purge(T0 + 600_000, 10)).toBe(0);
      await create(2);
      expect(await s.limits.purge(T0 + 700_000, 10)).toBeGreaterThanOrEqual(1);
      expect(await get(2, owner, T0)).toBeUndefined();
    });
  });
}
