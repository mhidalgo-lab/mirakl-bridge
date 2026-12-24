// SPDX-License-Identifier: Apache-2.0
// `SqlDriver` on Cloudflare D1 (P3-02). D1 has no interactive transactions; `batch` is atomic (one implicit
// transaction, rolled back on any error), which is exactly the contract of `SqlDriver.batch` (ADR-0018). The driver
// keeps no state between calls (no queue, no pending promise), so one driver may serve every request of an isolate
// without sharing in-flight I/O between requests (L-201). Foreign keys are always enforced on D1.
//
// The D1 types are structural, so this package needs no Workers type package and a test can hand it a fake.

import {
  createSqlStorage,
  type SqlDriver,
  type SqlRow,
  type SqlStatement,
  type SqlStorageOptions,
  type Storage,
} from '@mirakl-bridge/storage';

/** What D1 reports about one statement. Only the fields this driver reads. */
export interface D1ResultLike {
  readonly results?: readonly Record<string, unknown>[];
  readonly meta?: {
    readonly changes?: number;
    readonly rows_read?: number;
    readonly rows_written?: number;
  };
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  all(): Promise<D1ResultLike>;
  run(): Promise<D1ResultLike>;
}

export interface D1DatabaseLike {
  prepare(sql: string): D1PreparedStatementLike;
  batch(statements: D1PreparedStatementLike[]): Promise<D1ResultLike[]>;
}

/** Work one or more D1 calls did, as D1 reports it. */
export interface D1Usage {
  /** Round trips to D1 (a batch is one). */
  readonly calls: number;
  /** Statements run (each statement of a batch counts). */
  readonly statements: number;
  readonly rowsRead: number;
  readonly rowsWritten: number;
}

export interface D1DriverOptions {
  /** Called after every round trip with what it cost. Must not throw; used for measurement and logging. */
  readonly onUsage?: (usage: D1Usage) => void;
}

function prepare(db: D1DatabaseLike, s: SqlStatement): D1PreparedStatementLike {
  const stmt = db.prepare(s.sql);
  return s.params !== undefined && s.params.length > 0 ? stmt.bind(...s.params) : stmt;
}

function usageOf(results: readonly D1ResultLike[]): D1Usage {
  let rowsRead = 0;
  let rowsWritten = 0;
  for (const r of results) {
    rowsRead += r.meta?.rows_read ?? 0;
    rowsWritten += r.meta?.rows_written ?? 0;
  }
  return { calls: 1, statements: results.length, rowsRead, rowsWritten };
}

/** D1 returns JS numbers, strings and null for SQLite values; anything else (an ArrayBuffer) is not ours. */
function toRow(r: Record<string, unknown>): SqlRow {
  return r as SqlRow;
}

export function openD1Driver(db: D1DatabaseLike, options: D1DriverOptions = {}): SqlDriver {
  const report = (results: readonly D1ResultLike[]): void => {
    if (options.onUsage === undefined) return;
    try {
      options.onUsage(usageOf(results));
    } catch {
      // measurement never fails a query
    }
  };
  return {
    async all(s) {
      const result = await prepare(db, s).all();
      report([result]);
      return (result.results ?? []).map(toRow);
    },
    async run(s) {
      const result = await prepare(db, s).run();
      report([result]);
      return { changes: Number(result.meta?.changes ?? 0) };
    },
    async batch(statements) {
      if (statements.length === 0) return [];
      const results = await db.batch(statements.map((s) => prepare(db, s)));
      report(results);
      return results.map((r) => ({ changes: Number(r.meta?.changes ?? 0) }));
    },
    // The binding belongs to the platform: nothing to close.
    async close() {},
  };
}

/** The whole storage on a D1 database; call `migrate()` before use (the Worker does it once per isolate at boot). */
export function openD1Storage(
  db: D1DatabaseLike,
  options: D1DriverOptions & Pick<SqlStorageOptions, 'onAudit'> = {},
): Storage {
  const { onAudit, ...driver } = options;
  return createSqlStorage(openD1Driver(db, driver), onAudit === undefined ? {} : { onAudit });
}

/** A running total of D1 work, for tests and benchmarks: `take()` returns the total since the last `take()`. */
export interface MeteredD1 {
  readonly onUsage: (usage: D1Usage) => void;
  take(): D1Usage;
}

export function meteredD1(): MeteredD1 {
  let total: D1Usage = { calls: 0, statements: 0, rowsRead: 0, rowsWritten: 0 };
  return {
    onUsage(u) {
      total = {
        calls: total.calls + u.calls,
        statements: total.statements + u.statements,
        rowsRead: total.rowsRead + u.rowsRead,
        rowsWritten: total.rowsWritten + u.rowsWritten,
      };
    },
    take() {
      const out = total;
      total = { calls: 0, statements: 0, rowsRead: 0, rowsWritten: 0 };
      return out;
    },
  };
}
