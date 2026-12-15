// SPDX-License-Identifier: Apache-2.0
import type { CredentialRecord, Page, PageRequest, SealedSecret, Storage } from '@mirakl-bridge/storage';
import { describe, expect, it } from 'vitest';
import {
  credentialAad,
  generateMasterKey,
  loadKeyring,
  rotateCredentials,
  seal,
  unseal,
} from '../src/index.ts';

const K1 = generateMasterKey(1);
const K2 = generateMasterKey(2);
const aadOf = (id: string): string => credentialAad({ id, instanceId: 'ins_1', role: 'operator' });

const same = (a: SealedSecret | undefined, b: SealedSecret): boolean =>
  a !== undefined && a.kv === b.kv && a.dk === b.dk && a.iv === b.iv && a.ct === b.ct;

function fakeCredentials(
  initial: Map<string, SealedSecret>,
  failOnNth?: number,
  beforeUpdate?: (id: string) => void,
) {
  let updates = 0;
  const credentials = {
    async listNotWrappedWith(kv: number, page?: PageRequest): Promise<Page<CredentialRecord>> {
      const limit = page?.limit ?? 50;
      const rows = [...initial.entries()]
        .filter(([id, s]) => s.kv !== kv && (page?.after === undefined || id > page.after))
        .sort(([a], [b]) => (a < b ? -1 : 1));
      const items = rows
        .slice(0, limit)
        .map(
          ([id, sealed]) =>
            ({ id, sealed, instanceId: 'ins_1', role: 'operator' }) as unknown as CredentialRecord,
        );
      const last = items.at(-1);
      return rows.length > limit && last ? { items, next: last.id } : { items };
    },
    async updateSealed(
      id: string,
      sealed: SealedSecret,
      _extra?: unknown,
      opts?: { expect?: SealedSecret },
    ): Promise<boolean> {
      updates++;
      if (failOnNth !== undefined && updates === failOnNth) throw new Error('disk gone');
      beforeUpdate?.(id);
      if (opts?.expect !== undefined && !same(initial.get(id), opts.expect)) return false;
      initial.set(id, sealed);
      return true;
    },
  };
  return { storage: { credentials } as unknown as Pick<Storage, 'credentials'>, updates: () => updates };
}

async function populate(n: number) {
  const old = await loadKeyring({ current: K1 });
  const rows = new Map<string, SealedSecret>();
  for (let i = 0; i < n; i++) {
    const id = `crd_${String(i).padStart(3, '0')}`;
    rows.set(id, await seal(old, `secret-${i}`, aadOf(id)));
  }
  return rows;
}

describe('rotateCredentials', () => {
  it('re-wraps every row across pages and is idempotent', async () => {
    const rows = await populate(7);
    const ring = await loadKeyring({ current: K2, previous: K1 });
    const { storage } = fakeCredentials(rows);
    const progress: number[] = [];
    const r = await rotateCredentials(storage, ring, {
      batchSize: 3,
      onProgress: (p) => progress.push(p.done),
    });
    expect(r.rewrapped).toBe(7);
    expect(progress).toEqual([1, 2, 3, 4, 5, 6, 7]);

    const only2 = await loadKeyring({ current: K2 });
    for (const [id, s] of rows) {
      expect(s.kv).toBe(2);
      expect((await unseal(only2, s, aadOf(id))).reveal()).toBe(`secret-${Number(id.slice(4))}`);
    }
    expect((await rotateCredentials(storage, ring, { batchSize: 3 })).rewrapped).toBe(0);
  });

  it('resumes after a thrown error mid-way', async () => {
    const rows = await populate(6);
    const ring = await loadKeyring({ current: K2, previous: K1 });
    const flaky = fakeCredentials(rows, 4);
    await expect(rotateCredentials(flaky.storage, ring, { batchSize: 2 })).rejects.toThrow('disk gone');
    expect([...rows.values()].filter((s) => s.kv === 2)).toHaveLength(3);

    const healthy = fakeCredentials(rows);
    const r = await rotateCredentials(healthy.storage, ring, { batchSize: 2 });
    expect(r.rewrapped).toBe(3);
    expect([...rows.values()].every((s) => s.kv === 2)).toBe(true);
  });

  it('resumes after an abort', async () => {
    const rows = await populate(5);
    const ring = await loadKeyring({ current: K2, previous: K1 });
    const { storage } = fakeCredentials(rows);
    const ctl = new AbortController();
    const first = await rotateCredentials(storage, ring, {
      batchSize: 2,
      signal: ctl.signal,
      onProgress: (p) => {
        if (p.done === 2) ctl.abort();
      },
    });
    expect(first.rewrapped).toBe(2);
    const second = await rotateCredentials(storage, ring, { batchSize: 2 });
    expect(second.rewrapped).toBe(3);
  });

  it('fails closed when a row needs a key that is not configured', async () => {
    const rows = await populate(2);
    const ring = await loadKeyring({ current: K2 });
    const { storage } = fakeCredentials(rows);
    const r = await rotateCredentials(storage, ring);
    expect(r.rewrapped).toBe(0);
    expect(r.failed.map((f) => [f.id, f.code])).toEqual([
      ['crd_000', 'unknown-version'],
      ['crd_001', 'unknown-version'],
    ]);
  });

  it('goes on past a bad row and reports it by id and code only', async () => {
    const rows = await populate(5);
    const ring = await loadKeyring({ current: K2, previous: K1 });
    // crd_002 was sealed for another instance: it does not open here.
    rows.set('crd_002', await seal(await loadKeyring({ current: K1 }), 'x', 'crd_002|ins_other|operator'));
    const r = await rotateCredentials(fakeCredentials(rows).storage, ring, { batchSize: 2 });
    expect(r.rewrapped).toBe(4);
    expect(r.failed.map((f) => [f.id, f.code])).toEqual([['crd_002', 'wrong-key']]);
    expect(JSON.stringify(r)).not.toContain('secret-');
    expect(rows.get('crd_002')?.kv).toBe(1);
  });

  it('never overwrites a row that was replaced while it was being re-wrapped', async () => {
    const rows = await populate(3);
    const ring = await loadKeyring({ current: K2, previous: K1 });
    const replacement = await seal(ring, 'replaced', aadOf('crd_001'));
    const fake = fakeCredentials(rows, undefined, (id) => {
      if (id === 'crd_001') rows.set(id, replacement); // a PUT /secret lands between the read and the write
    });
    const r = await rotateCredentials(fake.storage, ring, { batchSize: 10 });
    expect(r.rewrapped).toBe(2);
    expect(rows.get('crd_001')).toBe(replacement);
    expect((await unseal(ring, rows.get('crd_001') as SealedSecret, aadOf('crd_001'))).reveal()).toBe(
      'replaced',
    );
  });
});
