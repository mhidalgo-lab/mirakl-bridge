// SPDX-License-Identifier: Apache-2.0
// `config.apply` (ADR-0031): one batch, all or nothing, on every adapter. Data is invented ("Harbor Lane Market").
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConfigChanges, Storage } from '../src/index.ts';
import type { StorageHandle } from './contract.ts';

const T0 = Date.UTC(2026, 11, 22, 12);
const INS = `ins_${'a'.repeat(26)}`;
const WSP = `wsp_${'b'.repeat(26)}`;

export function describeConfigApplyContract(name: string, make: () => Promise<StorageHandle>): void {
  describe(`config apply: ${name}`, () => {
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

    const changes = (more: Partial<ConfigChanges> = {}): ConfigChanges => ({
      instances: [{ id: INS, name: 'harbor', apiBase: 'https://harbor-lane.mirakl.net/api' }],
      credentials: [],
      workspaces: [
        {
          id: WSP,
          slug: 'harbor',
          name: 'Harbor Lane',
          mode: 'pass-through',
          instanceId: INS,
          role: 'seller',
          groups: ['core'],
          customerData: false,
          accounting: false,
        },
      ],
      grants: [],
      secrets: [],
      workspaceUpdates: [],
      grantUpdates: [],
      audit: [{ at: T0, kind: 'admin', action: 'config.import', outcome: 'ok' }],
      expect: { instances: [], credentials: [], workspaces: [], grants: [], users: [] },
      ...more,
    });

    /** What is stored, as a planner would have read it. */
    const read = async (): Promise<ConfigChanges['expect']> => ({
      instances: (await s.instances.list()).items,
      credentials: (await s.credentials.list()).items,
      workspaces: (await s.workspaces.list()).items,
      grants: (await s.grants.list()).items,
      users: (await s.users.list()).items,
    });

    async function world(): Promise<{ user: string; credential: string; grant: string }> {
      await s.config.apply(changes({ workspaces: [] }), T0);
      const user = await s.users.create({ name: 'Ada', email: 'ada@example.com', role: 'member' }, T0);
      const credential = await s.credentials.create(
        {
          id: `crd_${'e'.repeat(26)}`,
          instanceId: INS,
          name: 'operator',
          role: 'operator',
          authKind: 'bearer',
          sealed: { v: 1, kv: 1, dk: 'a', iv: 'b', ct: 'c' },
          hint: '…',
        },
        T0,
      );
      await s.config.apply(changes({ instances: [], expect: await read() }), T0);
      const grant = await s.grants.create(
        {
          workspaceId: WSP,
          userId: user.id,
          groups: ['core'],
          shopIds: [3, 7],
          quotas: { callsPerDay: 'unlimited' },
          customerData: false,
          accounting: false,
        },
        T0,
      );
      await s.workspaces.update(WSP, { quotas: { callsPerDay: 5, upstreamPerDay: 9 } });
      return { user: user.id, credential: credential.id, grant: grant.id };
    }

    const update = (e: ConfigChanges['expect'], ids: { credential: string; grant: string }) =>
      changes({
        instances: [],
        workspaces: [],
        secrets: [{ id: ids.credential, sealed: { v: 1, kv: 1, dk: 'x', iv: 'y', ct: 'z' }, hint: '…' }],
        workspaceUpdates: [{ id: WSP, patch: { name: 'Planned' } }],
        grantUpdates: [{ id: ids.grant, patch: { groups: [] } }],
        expect: e,
      });

    it('applies while every record is as it was read, quotas and lists included', async () => {
      const ids = await world();
      await s.config.apply(update(await read(), ids), T0);
      expect((await s.workspaces.get(WSP))?.name).toBe('Planned');
      expect((await s.grants.get(ids.grant))?.groups).toEqual([]);
    });

    it.each([
      ['a removed grant', (ids: { grant: string }) => s.grants.delete(ids.grant, T0)],
      ['an edited grant', (ids: { grant: string }) => s.grants.update(ids.grant, { shopIds: null })],
      ['an edited workspace', () => s.workspaces.update(WSP, { quotas: { callsPerDay: 6 } })],
      [
        'a replaced secret',
        (ids: { credential: string }) =>
          s.credentials.updateSealed(ids.credential, { v: 1, kv: 1, dk: 'r', iv: 'b', ct: 'c' }),
      ],
      ['a changed email', (ids: { user: string }) => s.users.erase(ids.user, T0)],
    ])('writes nothing after %s', async (_name, meanwhile) => {
      const ids = await world();
      const planned = update(await read(), ids);
      await meanwhile(ids);
      const audited = (await s.audit.list()).items.length;
      const before = JSON.stringify(await read());
      await expect(s.config.apply(planned, T0)).rejects.toMatchObject({ code: 'conflict' });
      expect(JSON.stringify(await read())).toBe(before);
      expect((await s.audit.list()).items).toHaveLength(audited);
    });

    it('refuses an update of a record it was not told about', async () => {
      const ids = await world();
      const e = await read();
      await expect(s.config.apply(update({ ...e, grants: [] }, ids), T0)).rejects.toMatchObject({
        code: 'invalid',
      });
    });

    it('writes records that refer to each other, updates and audit', async () => {
      await s.config.apply(changes(), T0);
      expect((await s.workspaces.bySlug('harbor'))?.instanceId).toBe(INS);
      await s.config.apply(
        changes({
          instances: [],
          workspaces: [],
          workspaceUpdates: [{ id: WSP, patch: { name: 'New' } }],
          expect: await read(),
        }),
        T0,
      );
      expect((await s.workspaces.get(WSP))?.name).toBe('New');
      expect((await s.audit.list()).items).toHaveLength(2);
    });

    it('writes nothing when one statement fails', async () => {
      const failing = changes({
        grants: [
          {
            id: `grt_${'c'.repeat(26)}`,
            workspaceId: WSP,
            userId: `usr_${'d'.repeat(26)}`,
            groups: ['core'],
            customerData: false,
            accounting: false,
          },
        ],
      });
      await expect(s.config.apply(failing, T0)).rejects.toThrow();
      expect((await s.instances.list()).items).toEqual([]);
      expect((await s.workspaces.list()).items).toEqual([]);
      expect((await s.audit.list()).items).toEqual([]);
    });
  });
}
