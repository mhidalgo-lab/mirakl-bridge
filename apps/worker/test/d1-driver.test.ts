// SPDX-License-Identifier: Apache-2.0
// The D1 driver against the SqlDriver contract, on a recording fake (the real D1 runs in storage-contract.test.ts).
import { meteredD1, openD1Driver } from '@mirakl-bridge/storage-d1';
import { describe, expect, it } from 'vitest';

function fakeD1() {
  const log: string[] = [];
  const stmt = (sql: string, bound: unknown[] = []) => ({
    bind: (...values: unknown[]) => {
      log.push(`bind ${sql} ${JSON.stringify(values)}`);
      return stmt(sql, values);
    },
    all: async () => ({ results: [{ sql, bound }], meta: { rows_read: 2, rows_written: 0 } }),
    run: async () => ({ meta: { changes: 3, rows_read: 1, rows_written: 4 } }),
  });
  return {
    log,
    db: {
      prepare: (sql: string) => stmt(sql),
      batch: async (s: unknown[]) => {
        log.push(`batch ${s.length}`);
        return s.map(() => ({ meta: { changes: 1, rows_written: 2 } }));
      },
    },
  };
}

describe('openD1Driver', () => {
  it('binds only when there are parameters', async () => {
    const { db, log } = fakeD1();
    const d = openD1Driver(db);
    await d.all({ sql: 'SELECT 1' });
    await d.all({ sql: 'SELECT ?', params: [] });
    expect(log).toEqual([]);
    expect(await d.all({ sql: 'SELECT ?', params: ['a', 1, null] })).toEqual([
      { sql: 'SELECT ?', bound: ['a', 1, null] },
    ]);
  });

  it('reports changed rows of run and of each batch statement; an empty batch makes no call', async () => {
    const { db, log } = fakeD1();
    const d = openD1Driver(db);
    expect(await d.run({ sql: 'UPDATE t SET x = 1' })).toEqual({ changes: 3 });
    expect(await d.batch([])).toEqual([]);
    expect(log).toEqual([]);
    expect(await d.batch([{ sql: 'A' }, { sql: 'B', params: [1] }])).toEqual([
      { changes: 1 },
      { changes: 1 },
    ]);
    expect(log.at(-1)).toBe('batch 2');
  });

  it('meters round trips, statements and rows; a throwing meter never fails a query', async () => {
    const { db } = fakeD1();
    const meter = meteredD1();
    const d = openD1Driver(db, { onUsage: meter.onUsage });
    await d.all({ sql: 'S' });
    await d.run({ sql: 'U' });
    await d.batch([{ sql: 'A' }, { sql: 'B' }]);
    expect(meter.take()).toEqual({ calls: 3, statements: 4, rowsRead: 3, rowsWritten: 8 });
    expect(meter.take()).toEqual({ calls: 0, statements: 0, rowsRead: 0, rowsWritten: 0 });
    const loud = openD1Driver(db, {
      onUsage: () => {
        throw new Error('meter broke');
      },
    });
    await expect(loud.all({ sql: 'S' })).resolves.toHaveLength(1);
  });
});
