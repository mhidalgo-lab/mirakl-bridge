// SPDX-License-Identifier: Apache-2.0
// The cost bound of the audit queries, as the database sees it: both walk the `audit_at` index inside the time range
// and neither sorts a range or scans the table (P4-05). The statements are run through a recording driver.
import { createSqlStorage, type SqlDriver, type SqlStatement } from '@mirakl-bridge/storage';
import { describe, expect, it } from 'vitest';
import { openSqliteDriver } from '../src/index.ts';

describe('audit search and usage plans', () => {
  it('use audit_at for the range, in index order, with no sort and no table scan', async () => {
    const real = openSqliteDriver(':memory:');
    const seen: SqlStatement[] = [];
    const driver: SqlDriver = {
      all: (st) => (seen.push(st), real.all(st)),
      run: (st) => real.run(st),
      batch: (sts) => real.batch(sts),
      close: () => real.close(),
    };
    const s = createSqlStorage(driver);
    await s.migrate();
    for (let i = 0; i < 30; i++)
      await s.audit.append({ at: 1000 + i, kind: 'tool', action: 'list_orders', outcome: 'ok' });
    seen.length = 0;
    await s.audit.search({ from: 1000, to: 2000, kind: 'tool', action: 'x', limit: 5, scanCap: 100 });
    await s.audit.search({ from: 1000, to: 2000, limit: 5 });
    await s.audit.usage({ from: 1000, to: 2000 });
    expect(seen.length).toBe(4); // boundary + page, page, usage
    for (const st of seen) {
      const plan = (await real.all({ sql: `EXPLAIN QUERY PLAN ${st.sql}`, params: st.params ?? [] }))
        .map((r) => String(r['detail']))
        .join('\n');
      expect(plan, st.sql).toMatch(/SEARCH audit USING (COVERING )?INDEX audit_at \(at>/);
      expect(plan, st.sql).not.toMatch(/SCAN audit/);
      // Usage groups the capped set in memory (sorting groups); the searches never sort.
      if (st.sql.includes('MATERIALIZED')) {
        expect(plan.match(/audit USING/g)).toHaveLength(1); // the table is read once, into the CTE
        expect(plan).toContain('MATERIALIZE s');
      } else expect(plan, st.sql).not.toMatch(/TEMP B-TREE/);
    }
  });
});
