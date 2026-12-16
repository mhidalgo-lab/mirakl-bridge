// SPDX-License-Identifier: Apache-2.0
// Bounded audit search, usage statistics and id-to-name lookups (P4-05), on every adapter. Data is invented.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type NewAuditRecord, type Storage, StorageError } from '../src/index.ts';
import type { StorageHandle } from './contract.ts';

const T0 = 1_700_000_000_000;
const MIN = 60_000;
const row = (n: number, over: Partial<NewAuditRecord> = {}): NewAuditRecord => ({
  at: T0 + n * MIN,
  kind: 'tool',
  action: 'list_orders',
  outcome: 'ok',
  upstreamRequests: 1,
  durationMs: 100,
  ...over,
});

export function describeAuditSearchContract(name: string, make: () => Promise<StorageHandle>): void {
  describe(`audit search and usage: ${name}`, () => {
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
    const seed = async (rows: NewAuditRecord[]) => {
      for (const r of rows) await s.audit.append(r);
    };
    const all = async (q: Parameters<Storage['audit']['search']>[0]) => {
      const out: number[] = [];
      let after: string | undefined;
      let pages = 0;
      do {
        const p = await s.audit.search({ ...q, ...(after === undefined ? {} : { after }) });
        out.push(...p.items.map((i) => i.seq));
        after = p.next;
        pages++;
      } while (after !== undefined && pages < 200);
      return { seqs: out, pages };
    };

    it('needs a time range and refuses a bad one or bad filters', async () => {
      for (const q of [
        { from: 5, to: 5 },
        { from: 9, to: 5 },
        { from: 1.5, to: 5 },
        { from: 1, to: 5, limit: 0 },
        { from: 1, to: 5, limit: 501 },
        { from: 1, to: 5, scanCap: 99 },
        { from: 1, to: 5, kind: 'nope' as never },
        { from: 1, to: 5, outcome: 'nope' as never },
        { from: 1, to: 5, action: '' },
        { from: 1, to: 5, after: 'not-a-cursor' },
      ]) {
        await expect(s.audit.search(q), JSON.stringify(q)).rejects.toBeInstanceOf(StorageError);
      }
    });

    it('lists newest first inside [from, to) and pages by keyset', async () => {
      await seed(Array.from({ length: 12 }, (_, i) => row(i)));
      const page = await s.audit.search({ from: T0 + 2 * MIN, to: T0 + 10 * MIN, limit: 3 });
      expect(page.items.map((r) => r.at)).toEqual([9, 8, 7].map((n) => T0 + n * MIN));
      expect(page.truncated).toBe(false);
      const { seqs } = await all({ from: T0 + 2 * MIN, to: T0 + 10 * MIN, limit: 3 });
      expect(seqs).toHaveLength(8);
      expect(seqs).toEqual([...seqs].sort((a, b) => b - a));
      expect(new Set(seqs).size).toBe(8);
      expect((await s.audit.search({ from: T0 + 50 * MIN, to: T0 + 60 * MIN })).items).toEqual([]);
    });

    it('filters on every column and returns argNames as names', async () => {
      await seed([
        row(0, { userId: 'usr_a', workspaceId: 'wsp_a', argNames: ['order_id', 'shop_id'] }),
        row(1, { userId: 'usr_b', workspaceId: 'wsp_a', outcome: 'error', errorCode: 'MB_UPSTREAM' }),
        row(2, { kind: 'admin', action: 'grant.create', userId: 'usr_a' }),
        row(3, { kind: 'auth', action: 'token.refused', outcome: 'refused' }),
        row(4, { workspaceId: 'wsp_b', outcome: 'refused', errorCode: 'MB_RATE_LIMITED' }),
      ]);
      const q = { from: T0, to: T0 + 10 * MIN };
      const count = async (f: object) => (await s.audit.search({ ...q, ...f })).items.length;
      expect(await count({ kind: 'tool' })).toBe(3);
      expect(await count({ kind: 'admin' })).toBe(1);
      expect(await count({ action: 'list_orders' })).toBe(3);
      expect(await count({ outcome: 'refused' })).toBe(2);
      expect(await count({ userId: 'usr_a' })).toBe(2);
      expect(await count({ workspaceId: 'wsp_a' })).toBe(2);
      expect(await count({ errorCode: 'MB_UPSTREAM' })).toBe(1);
      expect(await count({ kind: 'tool', outcome: 'refused', workspaceId: 'wsp_b' })).toBe(1);
      expect(await count({ userId: 'usr_a" OR 1=1 --' })).toBe(0);
      const first = (await s.audit.search({ ...q, userId: 'usr_a', kind: 'tool' })).items[0];
      expect(first?.argNames).toEqual(['order_id', 'shop_id']);
    });

    it('never examines more than scanCap index entries: a rare filter becomes several cheap pages', async () => {
      // 450 rows, only every 90th matches; the window is 100 entries.
      await seed(
        Array.from({ length: 450 }, (_, i) => row(i, { action: i % 90 === 0 ? 'rare_tool' : 'common_tool' })),
      );
      const q = { from: T0, to: T0 + 1000 * MIN, action: 'rare_tool', scanCap: 100, limit: 50 };
      const first = await s.audit.search(q);
      // The newest 100 entries hold no match (matches are at 0, 90, 180, 270, 360: the newest is 360 = 90 entries back).
      expect(first.items.map((r) => r.at)).toEqual([T0 + 360 * MIN]);
      expect(first.truncated).toBe(true);
      expect(first.next).toBeDefined();
      const { seqs, pages } = await all(q);
      expect(seqs).toHaveLength(5);
      expect(pages).toBe(5);
      // A page with no match at all in its window still answers, with a way on.
      const none = await s.audit.search({ ...q, action: 'absent_tool' });
      expect(none.items).toEqual([]);
      expect(none.truncated).toBe(true);
      expect(none.next).toBeDefined();
      const end = await all({ ...q, action: 'absent_tool' });
      expect(end.seqs).toEqual([]);
      expect(end.pages).toBe(5); // 450 entries, 100 at a time
    });

    it('keeps rows that share a timestamp apart and in order', async () => {
      await seed(Array.from({ length: 7 }, () => row(1)));
      const { seqs } = await all({ from: T0, to: T0 + 5 * MIN, limit: 2 });
      expect(seqs).toHaveLength(7);
      expect(new Set(seqs).size).toBe(7);
      expect(seqs).toEqual([...seqs].sort((a, b) => b - a));
      const filtered = await all({ from: T0, to: T0 + 5 * MIN, limit: 2, kind: 'tool', scanCap: 100 });
      expect(filtered.seqs).toEqual(seqs);
    });

    it('sums tool calls per workspace, tool and user, busiest first, tools only', async () => {
      await seed([
        row(0, { workspaceId: 'wsp_a', userId: 'usr_a', upstreamRequests: 3, durationMs: 100 }),
        row(1, { workspaceId: 'wsp_a', userId: 'usr_b', upstreamRequests: 2, durationMs: 300 }),
        row(2, {
          workspaceId: 'wsp_b',
          userId: 'usr_a',
          action: 'get_order',
          outcome: 'error',
          durationMs: 50,
        }),
        row(3, {
          workspaceId: 'wsp_a',
          userId: 'usr_a',
          action: 'get_order',
          outcome: 'refused',
          upstreamRequests: 0,
        }),
        row(4, { kind: 'admin', action: 'grant.create', userId: 'usr_a', workspaceId: 'wsp_a' }),
        row(5, { kind: 'auth', action: 'token.refused', outcome: 'refused' }),
        row(99, { workspaceId: 'wsp_a', userId: 'usr_a' }), // outside the range
      ]);
      const u = await s.audit.usage({ from: T0, to: T0 + 10 * MIN });
      expect(u.scanned).toBe(6);
      expect(u.capped).toBe(false);
      expect(u.totals).toMatchObject({ calls: 4, upstreamRequests: 6, errors: 1, refused: 1 });
      expect(u.byWorkspace.map((g) => [g.key, g.calls, g.upstreamRequests])).toEqual([
        ['wsp_a', 3, 5],
        ['wsp_b', 1, 1],
      ]);
      expect(u.byTool.map((g) => [g.key, g.calls])).toEqual([
        ['list_orders', 2],
        ['get_order', 2],
      ]);
      expect(u.byUser.map((g) => [g.key, g.calls])).toEqual([
        ['usr_a', 3],
        ['usr_b', 1],
      ]);
      expect(u.byUser[1]?.avgDurationMs).toBe(300);
      const empty = await s.audit.usage({ from: T0 + 500 * MIN, to: T0 + 600 * MIN });
      expect(empty).toMatchObject({ scanned: 0, capped: false, byTool: [], totals: { calls: 0 } });
    });

    it('lists at most `top` groups and says when the scan cap cut the period short', async () => {
      await seed(
        Array.from({ length: 150 }, (_, i) => row(i, { action: `tool_${i % 15}`, userId: `usr_${i % 3}` })),
      );
      const u = await s.audit.usage({ from: T0, to: T0 + 1000 * MIN, top: 4, scanCap: 100 });
      expect(u.byTool).toHaveLength(4);
      expect(u.byUser).toHaveLength(3);
      expect(u.scanned).toBe(100);
      expect(u.capped).toBe(true);
      expect(u.totals.calls).toBe(100);
      await expect(s.audit.usage({ from: T0, to: T0 + 1, top: 51 })).rejects.toBeInstanceOf(StorageError);
    });

    it('resolves ids to names in a batch and leaves unknown ids out', async () => {
      const ada = await s.users.create({ name: 'Ada Harbor', email: 'ada@example.com', role: 'admin' }, T0);
      const i = await s.instances.create({ name: 'harbor', apiBase: 'https://harbor.example.test/api' }, T0);
      const w = await s.workspaces.create(
        {
          slug: 'lane',
          name: 'Lane',
          mode: 'pass-through',
          instanceId: i.id,
          role: 'operator',
          groups: ['orders'],
          customerData: false,
          accounting: false,
        },
        T0,
      );
      const n = await s.directory.names({
        users: [ada.id, ada.id, 'usr_unknownunknown', "x'; DROP TABLE users;--"],
        workspaces: [w.id],
      });
      expect([...n.users]).toEqual([[ada.id, 'Ada Harbor']]);
      expect([...n.workspaces]).toEqual([[w.id, 'Lane']]);
      const none = await s.directory.names({});
      expect(none.users.size + none.workspaces.size).toBe(0);
      const many = Array.from({ length: 200 }, (_, k) => `usr_${String(k).padStart(26, 'a')}`);
      expect((await s.directory.names({ users: many })).users.size).toBe(0);
      await expect(s.directory.names({ users: [...many, 'usr_zzzzzzzz'] })).rejects.toBeInstanceOf(
        StorageError,
      );
    });
  });
}
