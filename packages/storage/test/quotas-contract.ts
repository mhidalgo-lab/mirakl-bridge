// SPDX-License-Identifier: Apache-2.0
// Quota settings and counters (ADR-0028), on every adapter. Data is invented ("Harbor Lane Market").

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  effectiveQuotas,
  type GrantRecord,
  quotaPeriods,
  type Storage,
  type WorkspaceRecord,
} from '../src/index.ts';
import type { StorageHandle } from './contract.ts';

/** 2026-12-30T23:00:00Z: an hour from a new day, a day from a new month. */
const T0 = Date.UTC(2026, 11, 30, 23);
const HOUR = 3_600_000;

export function describeQuotaContract(name: string, make: () => Promise<StorageHandle>): void {
  describe(`quotas: ${name}`, () => {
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

    async function world(): Promise<{ workspace: WorkspaceRecord; grant: GrantRecord }> {
      const instance = await s.instances.create(
        { name: 'harbor', apiBase: 'https://harbor-lane.mirakl.net/api' },
        T0,
      );
      const workspace = await s.workspaces.create(
        {
          slug: 'open-one',
          name: 'Open one',
          mode: 'pass-through',
          instanceId: instance.id,
          role: 'seller',
          groups: ['core'],
          customerData: false,
          accounting: false,
        },
        T0,
      );
      const user = await s.users.create({ name: 'Ada', email: 'ada@example.com', role: 'member' }, T0);
      const grant = await s.grants.create(
        {
          workspaceId: workspace.id,
          userId: user.id,
          groups: ['core'],
          customerData: false,
          accounting: false,
        },
        T0,
      );
      return { workspace, grant };
    }

    it('stores settings field by field, and nothing when none is set', async () => {
      const { workspace, grant } = await world();
      expect(workspace.quotas).toBeUndefined();
      expect(grant.quotas).toBeUndefined();
      const w = await s.workspaces.update(workspace.id, { quotas: { callsPerDay: 10 } });
      expect(w.quotas).toEqual({ callsPerDay: 10 });
      expect((await s.workspaces.update(workspace.id, { quotas: { upstreamPerMonth: 500 } })).quotas).toEqual(
        { callsPerDay: 10, upstreamPerMonth: 500 },
      );
      expect((await s.workspaces.update(workspace.id, { name: 'Renamed' })).quotas).toEqual(
        w.quotas && {
          callsPerDay: 10,
          upstreamPerMonth: 500,
        },
      );
      const g = await s.grants.update(grant.id, {
        quotas: { callsPerDay: 'unlimited', callsPerMonth: 7 },
      });
      expect(g.quotas).toEqual({ callsPerDay: 'unlimited', callsPerMonth: 7 });
      expect(effectiveQuotas({ callsPerDay: 10, upstreamPerDay: 4 }, g.quotas)).toEqual({
        callsPerMonth: 7,
        upstreamPerDay: 4,
      });
      const cleared = await s.grants.update(grant.id, {
        quotas: { callsPerDay: null, callsPerMonth: null },
      });
      expect(cleared.quotas).toBeUndefined();
      await expect(s.workspaces.update(workspace.id, { quotas: { callsPerDay: 0 } })).rejects.toThrow(
        /quotas/,
      );
      await expect(
        s.workspaces.update(workspace.id, { quotas: { callsPerDay: 'unlimited' as never } }),
      ).rejects.toThrow(/quotas/);
      await expect(s.grants.update(grant.id, { quotas: { other: 1 } as never })).rejects.toThrow(/quotas/);
    });

    it('counts up to the limit exactly, and two callers cannot both take the last unit', async () => {
      const limits = { callsPerDay: 3 };
      for (let i = 1; i <= 2; i++)
        expect(await s.quotas.charge('grt_a', limits, 0, T0)).toMatchObject({
          charged: true,
          usage: { callsDay: i },
        });
      const both = await Promise.all([
        s.quotas.charge('grt_a', limits, 0, T0),
        s.quotas.charge('grt_a', limits, 0, T0),
      ]);
      expect(both.filter((c) => c.charged)).toHaveLength(1);
      expect((await s.quotas.usage(['grt_a'], T0)).get('grt_a')?.callsDay).toBe(3);
      // Another grant has its own count.
      expect((await s.quotas.charge('grt_b', limits, 0, T0)).charged).toBe(true);
    });

    it('reserves upstream requests and settles them to what the call made', async () => {
      const limits = { upstreamPerDay: 5 };
      const first = await s.quotas.charge('grt_a', limits, 3, T0);
      expect(first).toMatchObject({ charged: true, usage: { upstreamDay: 3 } });
      expect((await s.quotas.charge('grt_a', limits, 3, T0)).charged).toBe(false);
      // A tool that reads nothing is not stopped by the upstream quota.
      expect((await s.quotas.charge('grt_a', limits, 0, T0)).charged).toBe(true);
      await s.quotas.settle('grt_a', quotaPeriods(T0).day, -2, {
        at: T0,
        kind: 'tool',
        action: 'search_orders',
        outcome: 'ok',
      });
      expect((await s.audit.list()).items.map((r) => r.action)).toEqual(['search_orders']);
      expect(await s.quotas.charge('grt_a', limits, 4, T0)).toMatchObject({
        charged: true,
        usage: { upstreamDay: 5, callsDay: 3 },
      });
      await s.quotas.settle('grt_a', quotaPeriods(T0).day, -100);
      expect((await s.quotas.usage(['grt_a'], T0)).get('grt_a')?.upstreamDay).toBe(0);
    });

    it('starts again with the UTC day and month, and sums a month over its days', async () => {
      const limits = { callsPerDay: 1, callsPerMonth: 2 };
      expect((await s.quotas.charge('grt_a', limits, 0, T0 - 24 * HOUR)).charged).toBe(true);
      expect((await s.quotas.charge('grt_a', limits, 0, T0 - 24 * HOUR)).charged).toBe(false);
      expect(await s.quotas.charge('grt_a', limits, 0, T0)).toMatchObject({
        charged: true,
        usage: { callsDay: 1, callsMonth: 2 },
      });
      // A new day, the same month: the monthly quota still holds.
      expect((await s.quotas.charge('grt_a', limits, 0, T0 + HOUR)).charged).toBe(false);
      // A new month.
      expect(await s.quotas.charge('grt_a', limits, 0, T0 + 25 * HOUR)).toMatchObject({
        charged: true,
        usage: { callsDay: 1, callsMonth: 1 },
      });
    });

    it('purges the counters of past months only, with the limit rows', async () => {
      const limits = { callsPerDay: 9 };
      await s.quotas.charge('grt_a', limits, 0, T0);
      expect(await s.limits.purge(T0 + HOUR, 100)).toBe(0);
      expect(await s.limits.purge(T0 + 25 * HOUR, 100)).toBe(1);
      expect((await s.quotas.usage(['grt_a'], T0)).size).toBe(0);
    });
  });
}
