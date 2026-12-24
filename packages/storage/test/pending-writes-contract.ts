// SPDX-License-Identifier: Apache-2.0
// The pending-write store and the write switches (ADR-0024), on every adapter. Data is invented ("Harbor Lane Market").

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type NewAuditRecord,
  type NewPendingWrite,
  type PendingWriteScope,
  type Storage,
  StorageError,
} from '../src/index.ts';
import type { StorageHandle } from './contract.ts';

const T0 = 1_700_000_000_000;
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const hex = (n: number): string => n.toString(16).padStart(64, '0');
const pid = (n: number): string => n.toString(16).padStart(32, '0');
const wrote = (action: string, outcome: NewAuditRecord['outcome'] = 'ok'): NewAuditRecord => ({
  at: T0,
  kind: 'write',
  action,
  outcome,
  argNames: ['op=OR24'],
});

export function describePendingWritesContract(name: string, make: () => Promise<StorageHandle>): void {
  describe(`pending writes: ${name}`, () => {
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

    const rows = async () => (await s.audit.search({ from: 0, to: 2 * T0, limit: 200 })).items;

    async function world() {
      const ada = await s.users.create({ name: 'Ada', email: 'ada@harbor.test', role: 'member' }, T0);
      const bob = await s.users.create({ name: 'Bob', email: 'bob@harbor.test', role: 'member' }, T0);
      const inst = await s.instances.create(
        { name: 'harbor', apiBase: 'https://harbor.example.test/api' },
        T0,
      );
      const ws = await s.workspaces.create(
        {
          slug: 'harbor-ops',
          name: 'Harbor ops',
          mode: 'pass-through',
          instanceId: inst.id,
          role: 'operator',
          groups: ['orders'],
          customerData: false,
          accounting: false,
          writes: true,
          writesExperimental: true,
        },
        T0,
      );
      const grant = await s.grants.create(
        {
          workspaceId: ws.id,
          userId: ada.id,
          groups: ['orders'],
          customerData: false,
          accounting: false,
          writes: true,
        },
        T0,
      );
      const tok = await s.tokens.create(
        { kind: 'device', userId: ada.id, workspaceId: ws.id, name: 'laptop', hash: hex(1), writes: true },
        T0,
      );
      const tok2 = await s.tokens.create(
        { kind: 'device', userId: ada.id, workspaceId: ws.id, name: 'phone', hash: hex(2), writes: true },
        T0,
      );
      const scope: PendingWriteScope = { userId: ada.id, tokenId: tok.id, workspaceId: ws.id };
      return { ada, bob, ws, grant, tok, tok2, scope };
    }
    type W = Awaited<ReturnType<typeof world>>;
    const input = (w: W, n: number, over: Partial<NewPendingWrite> = {}): NewPendingWrite => ({
      id: pid(n),
      userId: w.ada.id,
      tokenId: w.tok.id,
      workspaceId: w.ws.id,
      grantId: w.grant.id,
      tool: 'confirm_order_shipment',
      connection: 'harbor',
      operation: 'OR24',
      fingerprint: 'f'.repeat(64),
      summary: 'Confirm shipment of order HL-1',
      changes: [{ label: 'Order HL-1', before: 'SHIPPING', after: 'SHIPPED' }],
      confirmations: [],
      notes: ['note'],
      targets: ['HL-1'],
      request: { path: { order_id: 'HL-1' } },
      expiresAt: T0 + 10 * MIN,
      ...over,
    });
    const propose = (w: W, n: number, over: Partial<NewPendingWrite> = {}) =>
      s.pendingWrites.create(input(w, n, over), T0, { maxPending: 50, audit: wrote('write.proposed') });
    const limits = (w: W, grant = 20, deployment = 200) => ({ grantId: w.grant.id, grant, deployment });
    const approve = (w: W, n: number, over: { now?: number; l?: ReturnType<typeof limits> } = {}) =>
      s.pendingWrites.decide(
        pid(n),
        { userId: w.ada.id },
        'approve',
        'panel',
        over.now ?? T0 + MIN,
        over.l ?? limits(w),
        { audit: wrote('write.approved') },
      );

    describe('switches', () => {
      it('approves nothing and charges nothing once a switch is off (writes_off)', async () => {
        const w = await world();
        await propose(w, 1);
        await s.grants.update(w.grant.id, { writes: false });
        expect(await approve(w, 1, { l: limits(w, 1, 2) })).toBe('writes_off');
        expect(await s.pendingWrites.remaining(limits(w, 1, 2), T0 + MIN)).toMatchObject({
          grant: 1,
          deployment: 2,
        });
      });

      it('defaults to off and round-trips through create and update', async () => {
        const w = await world();
        const inst = await s.instances.create(
          { name: 'plain', apiBase: 'https://plain.example.test/api' },
          T0,
        );
        const plain = await s.workspaces.create(
          {
            slug: 'plain',
            name: 'Plain',
            mode: 'pass-through',
            instanceId: inst.id,
            role: 'operator',
            groups: ['orders'],
            customerData: false,
            accounting: false,
          },
          T0,
        );
        expect(plain).toMatchObject({ writes: false, writesExperimental: false, approvalPolicy: 'panel' });
        const plainGrant = await s.grants.create(
          {
            workspaceId: plain.id,
            userId: w.bob.id,
            groups: ['orders'],
            customerData: false,
            accounting: false,
          },
          T0,
        );
        expect(plainGrant.writes).toBe(false);
        const plainTok = await s.tokens.create(
          { kind: 'device', userId: w.bob.id, workspaceId: plain.id, name: 'b', hash: hex(99) },
          T0,
        );
        expect(plainTok.writes).toBe(false);
        const ws = await s.workspaces.update(w.ws.id, {
          writes: true,
          writesExperimental: true,
          approvalPolicy: 'client',
        });
        expect(ws).toMatchObject({ writes: true, writesExperimental: true, approvalPolicy: 'client' });
        expect((await s.grants.update(w.grant.id, { writes: true })).writes).toBe(true);
        const t = await s.tokens.create(
          {
            kind: 'device',
            userId: w.ada.id,
            workspaceId: w.ws.id,
            name: 'writer',
            hash: hex(9),
            writes: true,
          },
          T0,
        );
        expect(t.writes).toBe(true);
        const access = await s.access(hex(9), 'harbor-ops', T0);
        expect(access?.token.writes).toBe(true);
        expect(access?.grant.writes).toBe(true);
        expect(access?.workspace.approvalPolicy).toBe('client');
      });

      it('refuses an unknown approval policy', async () => {
        const w = await world();
        await expect(
          s.workspaces.update(w.ws.id, { approvalPolicy: 'both' as never }),
        ).rejects.toBeInstanceOf(StorageError);
      });

      it('accepts audit rows of kind write with the outcome unknown', async () => {
        await s.audit.append({ ...wrote('write.outcome', 'unknown'), errorCode: 'MB_TIMEOUT' });
        expect((await rows()).map((r) => [r.kind, r.outcome])).toEqual([['write', 'unknown']]);
      });
    });

    describe('create and get', () => {
      it('stores a pending write with its audit row, and only its owner reads it', async () => {
        const w = await world();
        const p = await propose(w, 1);
        expect(p).toMatchObject({ id: pid(1), status: 'pending', operation: 'OR24', targets: ['HL-1'] });
        expect(p.request).toEqual({ path: { order_id: 'HL-1' } });
        expect((await rows()).map((r) => r.action)).toEqual(['write.proposed']);
        expect(await s.pendingWrites.get(pid(1), w.scope)).toMatchObject({ id: pid(1) });
        expect(await s.pendingWrites.get(pid(1), { userId: w.ada.id })).toBeDefined();
        // another person, another token, another workspace, a malformed id
        expect(await s.pendingWrites.get(pid(1), { ...w.scope, userId: w.bob.id })).toBeUndefined();
        expect(await s.pendingWrites.get(pid(1), { ...w.scope, tokenId: w.tok2.id })).toBeUndefined();
        expect(await s.pendingWrites.get(pid(1), { ...w.scope, workspaceId: 'wsp_other' })).toBeUndefined();
        expect(await s.pendingWrites.get('nope', w.scope)).toBeUndefined();
        expect(await s.pendingWrites.get(pid(2), w.scope)).toBeUndefined();
      });

      it('refuses a duplicate id and caps the live pending writes per person, with no audit row', async () => {
        const w = await world();
        await propose(w, 1);
        await expect(propose(w, 1)).rejects.toBeInstanceOf(StorageError);
        expect((await rows()).length).toBe(1);
        await expect(
          s.pendingWrites.create(input(w, 2), T0, { maxPending: 1, audit: wrote('write.proposed') }),
        ).rejects.toMatchObject({ code: 'conflict', message: 'pending-cap' });
        expect((await rows()).length).toBe(1);
        // expired ones do not count
        await s.pendingWrites.create(input(w, 3), T0 + 20 * MIN, {
          maxPending: 1,
          audit: wrote('write.proposed'),
        });
      });

      it('lists only the live pending writes of a person, newest first', async () => {
        const w = await world();
        await propose(w, 1);
        await s.pendingWrites.create(input(w, 2), T0 + 1, { maxPending: 50, audit: wrote('write.proposed') });
        await propose(w, 3, { expiresAt: T0 + MIN });
        expect((await s.pendingWrites.listPending(w.ada.id, T0 + 2 * MIN)).map((p) => p.id)).toEqual([
          pid(2),
          pid(1),
        ]);
        await approve(w, 1);
        expect((await s.pendingWrites.listPending(w.ada.id, T0 + 2 * MIN)).map((p) => p.id)).toEqual([
          pid(2),
        ]);
        expect(await s.pendingWrites.listPending(w.bob.id, T0)).toEqual([]);
      });
    });

    describe('a proposer who lost access while the call ran (P9-14)', () => {
      const refused = async (w: W, n: number) => {
        const before = (await rows()).length;
        await expect(propose(w, n)).rejects.toMatchObject({ code: 'conflict', message: 'access-ended' });
        expect(await s.pendingWrites.get(pid(n), w.scope)).toBeUndefined();
        expect((await rows()).length).toBe(before); // no proposal row either
      };

      it('stores nothing for a person erased meanwhile', async () => {
        const w = await world();
        await s.users.create({ name: 'Root', email: 'root@harbor.test', role: 'owner' }, T0);
        await s.users.erase(w.ada.id, T0);
        await refused(w, 1);
      });

      it('stores nothing with a revoked token or a removed grant', async () => {
        const w = await world();
        await s.tokens.revoke(w.tok.id, T0);
        await refused(w, 1);
        await propose(w, 2, { tokenId: w.tok2.id });
        await s.grants.delete(w.grant.id, T0);
        await expect(propose(w, 3, { tokenId: w.tok2.id })).rejects.toMatchObject({
          message: 'access-ended',
        });
      });
    });

    describe('decide', () => {
      it('approves once, charges both windows and writes the audit row', async () => {
        const w = await world();
        await propose(w, 1);
        expect(await approve(w, 1)).toBe('ok');
        const p = await s.pendingWrites.get(pid(1), w.scope);
        expect(p).toMatchObject({ status: 'approved', approvedVia: 'panel', approvedAt: T0 + MIN });
        expect(await s.pendingWrites.remaining(limits(w), T0 + MIN)).toEqual({ grant: 19, deployment: 199 });
        expect((await rows()).map((r) => r.action).sort()).toEqual(['write.approved', 'write.proposed']);
        // a second approval changes nothing: not pending any more, nothing charged, no audit row
        expect(await approve(w, 1)).toBe('not_pending');
        expect(await s.pendingWrites.remaining(limits(w), T0 + MIN)).toEqual({ grant: 19, deployment: 199 });
        expect((await rows()).length).toBe(2);
      });

      it("is the person's own: another person, another token and an expired write are not pending", async () => {
        const w = await world();
        await propose(w, 1);
        const by = (scope: PendingWriteScope, now = T0 + MIN) =>
          s.pendingWrites.decide(pid(1), scope, 'approve', 'client', now, limits(w));
        expect(await by({ userId: w.bob.id })).toBe('not_pending');
        expect(await by({ ...w.scope, tokenId: w.tok2.id })).toBe('not_pending');
        expect(await by(w.scope, T0 + 11 * MIN)).toBe('not_pending');
        expect(await s.pendingWrites.remaining(limits(w), T0 + 11 * MIN)).toEqual({
          grant: 20,
          deployment: 200,
        });
        expect(await by(w.scope)).toBe('ok');
        expect((await s.pendingWrites.get(pid(1), w.scope))?.approvedVia).toBe('client');
      });

      it('refuses when the grant window is used up, charging nothing and writing no row', async () => {
        const w = await world();
        for (const n of [1, 2, 3]) await propose(w, n);
        const l = limits(w, 2, 200);
        expect(await approve(w, 1, { l })).toBe('ok');
        expect(await approve(w, 2, { l })).toBe('ok');
        const before = (await rows()).length;
        expect(await approve(w, 3, { l })).toBe('limit');
        expect((await s.pendingWrites.get(pid(3), w.scope))?.status).toBe('pending');
        expect(await s.pendingWrites.remaining(l, T0 + MIN)).toEqual({ grant: 0, deployment: 198 });
        expect((await rows()).length).toBe(before);
        // the window is a day: after it the allowance is back
        expect(await approve(w, 3, { l, now: T0 + 5 * MIN })).toBe('limit');
        await s.pendingWrites.create(input(w, 4, { expiresAt: T0 + DAY + 10 * MIN }), T0 + DAY, {
          maxPending: 50,
          audit: wrote('write.proposed'),
        });
        expect(
          await s.pendingWrites.decide(pid(4), { userId: w.ada.id }, 'approve', 'panel', T0 + DAY + MIN, l),
        ).toBe('ok');
        expect(await s.pendingWrites.remaining(l, T0 + DAY + MIN)).toEqual({ grant: 1, deployment: 199 });
      });

      it('refuses when the deployment window is used up and leaves the grant window alone', async () => {
        const w = await world();
        for (const n of [1, 2]) await propose(w, n);
        const l = limits(w, 20, 1);
        expect(await approve(w, 1, { l })).toBe('ok');
        expect(await approve(w, 2, { l })).toBe('limit');
        expect(await s.pendingWrites.remaining(l, T0 + MIN)).toEqual({ grant: 19, deployment: 0 });
      });

      it('counts per grant and per deployment independently', async () => {
        const w = await world();
        const carol = await s.users.create({ name: 'Carol', email: 'carol@harbor.test', role: 'member' }, T0);
        const g2 = await s.grants.create(
          {
            workspaceId: w.ws.id,
            userId: carol.id,
            groups: ['orders'],
            customerData: false,
            accounting: false,
            writes: true,
          },
          T0,
        );
        const t3 = await s.tokens.create(
          { kind: 'device', userId: carol.id, workspaceId: w.ws.id, name: 'c', hash: hex(3), writes: true },
          T0,
        );
        await propose(w, 1);
        await s.pendingWrites.create(input(w, 2, { userId: carol.id, tokenId: t3.id, grantId: g2.id }), T0, {
          maxPending: 50,
          audit: wrote('write.proposed'),
        });
        expect(await approve(w, 1, { l: limits(w, 1, 2) })).toBe('ok');
        expect(
          await s.pendingWrites.decide(pid(2), { userId: carol.id }, 'approve', 'panel', T0 + MIN, {
            grantId: g2.id,
            grant: 1,
            deployment: 2,
          }),
        ).toBe('ok');
        expect(
          await s.pendingWrites.remaining({ grantId: g2.id, grant: 1, deployment: 2 }, T0 + MIN),
        ).toEqual({
          grant: 0,
          deployment: 0,
        });
        expect(await s.pendingWrites.remaining(limits(w, 1, 2), T0 + MIN)).toEqual({
          grant: 0,
          deployment: 0,
        });
      });

      it('declines without charging, and a declined write cannot be approved', async () => {
        const w = await world();
        await propose(w, 1);
        expect(
          await s.pendingWrites.decide(pid(1), w.scope, 'decline', 'client', T0 + MIN, limits(w), {
            audit: wrote('write.declined', 'refused'),
          }),
        ).toBe('ok');
        expect(await s.pendingWrites.get(pid(1), w.scope)).toMatchObject({
          status: 'declined',
          endedAt: T0 + MIN,
        });
        expect(await s.pendingWrites.remaining(limits(w), T0 + MIN)).toEqual({ grant: 20, deployment: 200 });
        expect(await approve(w, 1)).toBe('not_pending');
        expect((await rows()).map((r) => [r.action, r.outcome]).sort()).toEqual([
          ['write.declined', 'refused'],
          ['write.proposed', 'ok'],
        ]);
      });

      it('works without limits (stdio-style callers) and with only one of them', async () => {
        const w = await world();
        await propose(w, 1);
        expect(
          await s.pendingWrites.decide(pid(1), w.scope, 'approve', 'client', T0 + MIN, {
            grantId: w.grant.id,
          }),
        ).toBe('ok');
        await propose(w, 2);
        expect(
          await s.pendingWrites.decide(pid(2), w.scope, 'approve', 'client', T0 + MIN, {
            grantId: w.grant.id,
            deployment: 5,
          }),
        ).toBe('ok');
        expect(await s.pendingWrites.remaining(limits(w), T0 + MIN)).toEqual({ grant: 20, deployment: 199 });
      });

      it('rolls everything back when the audit insert fails', async () => {
        const w = await world();
        await propose(w, 1);
        await expect(
          s.pendingWrites.decide(pid(1), w.scope, 'approve', 'client', T0 + MIN, limits(w), {
            audit: { ...wrote('write.approved'), kind: 'nope' as never },
          }),
        ).rejects.toBeInstanceOf(StorageError);
        expect((await s.pendingWrites.get(pid(1), w.scope))?.status).toBe('pending');
        expect(await s.pendingWrites.remaining(limits(w), T0 + MIN)).toEqual({ grant: 20, deployment: 200 });
      });
    });

    describe('claim and finish', () => {
      const fp = 'f'.repeat(64);
      const claim = (w: W, n: number, f = fp, now = T0 + 2 * MIN, a = wrote('write.intent')) =>
        s.pendingWrites.claim(pid(n), w.scope, f, now, { audit: a });

      it('claims an approved write once, with its intent row in the same step', async () => {
        const w = await world();
        await propose(w, 1);
        expect(await claim(w, 1)).toBe('not_approved');
        await s.pendingWrites.decide(pid(1), w.scope, 'approve', 'client', T0 + MIN, limits(w));
        expect(await claim(w, 1)).toBe('claimed');
        expect((await s.pendingWrites.get(pid(1), w.scope))?.status).toBe('executing');
        expect((await rows()).map((r) => r.action).sort()).toEqual(['write.intent', 'write.proposed']);
        expect(await claim(w, 1)).toBe('not_approved');
        expect((await rows()).filter((r) => r.action === 'write.intent').length).toBe(1);
      });

      it('refuses another fingerprint, an expired approval, another token or person; no intent row', async () => {
        const w = await world();
        await propose(w, 1);
        await s.pendingWrites.decide(pid(1), w.scope, 'approve', 'client', T0 + MIN, limits(w));
        expect(await claim(w, 1, 'a'.repeat(64))).toBe('mismatch');
        expect(await claim(w, 1, fp, T0 + 11 * MIN)).toBe('expired');
        expect(
          await s.pendingWrites.claim(pid(1), { ...w.scope, tokenId: w.tok2.id }, fp, T0 + 2 * MIN, {
            audit: wrote('write.intent'),
          }),
        ).toBe('not_approved');
        expect(
          await s.pendingWrites.claim(pid(1), { ...w.scope, userId: w.bob.id }, fp, T0 + 2 * MIN, {
            audit: wrote('write.intent'),
          }),
        ).toBe('not_approved');
        expect((await rows()).map((r) => r.action)).toEqual(['write.proposed']);
        expect((await s.pendingWrites.get(pid(1), w.scope))?.status).toBe('approved');
      });

      it('fails closed: when the intent row cannot be written the claim does not happen', async () => {
        const w = await world();
        await propose(w, 1);
        await s.pendingWrites.decide(pid(1), w.scope, 'approve', 'client', T0 + MIN, limits(w));
        await expect(
          claim(w, 1, fp, T0 + 2 * MIN, { ...wrote('write.intent'), kind: 'nope' as never }),
        ).rejects.toBeInstanceOf(StorageError);
        expect((await s.pendingWrites.get(pid(1), w.scope))?.status).toBe('approved');
        expect(await claim(w, 1)).toBe('claimed');
      });

      it('finishes an executing write once, with its outcome row', async () => {
        const w = await world();
        await propose(w, 1);
        await s.pendingWrites.decide(pid(1), w.scope, 'approve', 'client', T0 + MIN, limits(w));
        const fin = (outcome: 'ok' | 'error' | 'unknown', code: string | null = null) =>
          s.pendingWrites.finish(pid(1), w.scope, outcome, code, T0 + 3 * MIN, {
            audit: wrote('write.outcome', outcome),
          });
        expect(await fin('ok')).toBe(false); // not executing yet
        await claim(w, 1);
        expect(await fin('unknown', 'MB_TIMEOUT')).toBe(true);
        expect(await s.pendingWrites.get(pid(1), w.scope)).toMatchObject({
          status: 'done',
          outcome: 'unknown',
          errorCode: 'MB_TIMEOUT',
          endedAt: T0 + 3 * MIN,
        });
        expect(await fin('ok')).toBe(false);
        const outcomes = (await rows()).filter((r) => r.action === 'write.outcome');
        expect(outcomes.map((r) => [r.outcome])).toEqual([['unknown']]);
      });
    });

    describe('the text of an ended write (P9-14, finding F1)', () => {
      const cleared = { summary: '', changes: [], confirmations: [], notes: [], request: null };
      const kept = { tool: 'confirm_order_shipment', fingerprint: 'f'.repeat(64), targets: ['HL-1'] };

      it('goes in the step that declines it', async () => {
        const w = await world();
        await propose(w, 1);
        await s.pendingWrites.decide(pid(1), w.scope, 'decline', 'panel', T0 + MIN, limits(w));
        expect(await s.pendingWrites.get(pid(1), w.scope)).toMatchObject({
          ...cleared,
          ...kept,
          status: 'declined',
        });
      });

      it.each(['ok', 'error', 'unknown'] as const)(
        'stays while it is approved or being sent, and goes with the outcome %s',
        async (outcome) => {
          const w = await world();
          await propose(w, 1);
          await approve(w, 1);
          await s.pendingWrites.claim(pid(1), w.scope, 'f'.repeat(64), T0 + 2 * MIN, {
            audit: wrote('write.intent'),
          });
          expect((await s.pendingWrites.get(pid(1), w.scope))?.summary).not.toBe('');
          await s.pendingWrites.finish(pid(1), w.scope, outcome, null, T0 + 3 * MIN);
          expect(await s.pendingWrites.get(pid(1), w.scope)).toMatchObject({
            ...cleared,
            ...kept,
            status: 'done',
            outcome,
          });
        },
      );

      it('goes with the purge once it expired, whatever its state, and not before', async () => {
        const w = await world();
        await propose(w, 1); // never decided
        await propose(w, 2); // approved, never sent
        await approve(w, 2);
        await s.pendingWrites.purge(T0 + 10 * MIN - 1, 1);
        expect((await s.pendingWrites.get(pid(1), w.scope))?.summary).not.toBe('');
        // Every expired one goes, also when the batch of rows to delete is smaller.
        expect(await s.pendingWrites.purge(T0 + 10 * MIN, 1)).toBe(0);
        for (const n of [1, 2])
          expect(await s.pendingWrites.get(pid(n), w.scope)).toMatchObject({ ...cleared, ...kept });
      });
    });

    describe('erasing the person (P9-14, finding F2)', () => {
      it('deletes their pending writes, and keeps one being sent without its text until its outcome', async () => {
        const w = await world();
        await s.users.create({ name: 'Root', email: 'root@harbor.test', role: 'owner' }, T0);
        await propose(w, 1); // waiting
        await propose(w, 2); // declined
        await s.pendingWrites.decide(pid(2), w.scope, 'decline', 'panel', T0 + MIN, limits(w));
        await propose(w, 3); // being sent
        await approve(w, 3);
        await s.pendingWrites.claim(pid(3), w.scope, 'f'.repeat(64), T0 + 2 * MIN, {
          audit: wrote('write.intent'),
        });
        const bobsGrant = await s.grants.create(
          {
            workspaceId: w.ws.id,
            userId: w.bob.id,
            groups: ['orders'],
            customerData: false,
            accounting: false,
            writes: true,
          },
          T0,
        );
        const bobsToken = await s.tokens.create(
          {
            kind: 'device',
            userId: w.bob.id,
            workspaceId: w.ws.id,
            name: 'desk',
            hash: hex(3),
            writes: true,
          },
          T0,
        );
        const bobs = { userId: w.bob.id, grantId: bobsGrant.id, tokenId: bobsToken.id };
        await s.pendingWrites.create(input(w, 4, bobs), T0, {
          maxPending: 50,
          audit: wrote('write.proposed'),
        });

        await s.users.erase(w.ada.id, T0 + 3 * MIN);

        for (const n of [1, 2]) expect(await s.pendingWrites.get(pid(n), w.scope)).toBeUndefined();
        expect(await s.pendingWrites.get(pid(3), w.scope)).toMatchObject({
          status: 'executing',
          summary: '',
          changes: [],
          notes: [],
          request: null,
        });
        expect((await s.pendingWrites.get(pid(4), { userId: w.bob.id }))?.summary).not.toBe('');
        expect(
          await s.pendingWrites.finish(pid(3), w.scope, 'ok', null, T0 + 4 * MIN, {
            audit: wrote('write.outcome'),
          }),
        ).toBe(true);
        expect((await rows()).filter((r) => r.action === 'write.outcome')).toHaveLength(1);
      });
    });

    describe('purge', () => {
      it('deletes writes 24 hours after they ended or expired, in bounded batches', async () => {
        const w = await world();
        await propose(w, 1); // expires T0 + 10 min, never decided
        await propose(w, 2); // declined
        await s.pendingWrites.decide(pid(2), w.scope, 'decline', 'panel', T0 + MIN, limits(w));
        await s.pendingWrites.create(input(w, 3, { expiresAt: T0 + 3 * DAY }), T0, {
          maxPending: 50,
          audit: wrote('write.proposed'),
        });
        expect(await s.pendingWrites.purge(T0 + DAY, 10)).toBe(0);
        expect(await s.pendingWrites.purge(T0 + DAY + 11 * MIN, 1)).toBe(1);
        expect(await s.pendingWrites.purge(T0 + DAY + 11 * MIN, 10)).toBe(1);
        expect(await s.pendingWrites.get(pid(3), w.scope)).toBeDefined();
        expect(await s.pendingWrites.get(pid(1), w.scope)).toBeUndefined();
        expect(await s.pendingWrites.purge(T0 + 5 * DAY, 10)).toBe(1);
      });
    });
  });
}
