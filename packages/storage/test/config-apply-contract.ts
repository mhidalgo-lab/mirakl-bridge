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
      ...more,
    });

    it('writes records that refer to each other, updates and audit', async () => {
      await s.config.apply(changes(), T0);
      expect((await s.workspaces.bySlug('harbor'))?.instanceId).toBe(INS);
      await s.config.apply(
        changes({ instances: [], workspaces: [], workspaceUpdates: [{ id: WSP, patch: { name: 'New' } }] }),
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
