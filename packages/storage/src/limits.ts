// SPDX-License-Identifier: Apache-2.0
// Shared limits in SQL (P2-07, L-202): they hold across processes because each decision is one statement or one batch.

import { type LimitStore, type SqlDriver, type SqlStatement, StorageError } from './types.ts';

const posInt = (n: number, what: string): void => {
  if (!Number.isSafeInteger(n) || n < 1)
    throw new StorageError('invalid', `${what} must be a positive integer`);
};

/**
 * The limit tables in their final shape, for a store that is not the main database (the exact limiter's Durable
 * Object, P3-11). The main database gets the same tables from the migrations above all else.
 */
export const LIMIT_TABLES: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS limit_windows (
    key TEXT PRIMARY KEY NOT NULL,
    window_start INTEGER NOT NULL,
    count INTEGER NOT NULL,
    allowed INTEGER NOT NULL,
    window_ms INTEGER NOT NULL DEFAULT 3600000
  )`,
  `CREATE TABLE IF NOT EXISTS limit_leases (
    id TEXT PRIMARY KEY NOT NULL,
    key TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS limit_leases_key ON limit_leases (key, expires_at)',
  `CREATE TABLE IF NOT EXISTS limit_backoff (
    key TEXT PRIMARY KEY NOT NULL,
    until INTEGER NOT NULL
  )`,
];

export function createLimitStore(
  driver: SqlDriver,
  newLeaseId: (prefix: string) => string,
  /** More expired rows to delete in the same batch as `purge` (the main database's quota counters, ADR-0028, and tasks, ADR-0030). */
  alsoPurge?: (now: number, max: number) => readonly SqlStatement[],
): LimitStore {
  const count = async (key: string, now: number): Promise<number> => {
    const rows = await driver.all({
      sql: 'SELECT COUNT(*) AS n FROM limit_leases WHERE key = ? AND expires_at > ?',
      params: [key, now],
    });
    return Number(rows[0]?.['n'] ?? 0);
  };
  return {
    async hit(key, limit, windowMs, now) {
      posInt(limit, 'limit');
      posInt(windowMs, 'windowMs');
      // One atomic upsert: a new key opens a window; an expired window restarts; a full window refuses.
      const rows = await driver.all({
        sql: `INSERT INTO limit_windows (key, window_start, count, allowed, window_ms) VALUES (?, ?, 1, 1, ?)
          ON CONFLICT (key) DO UPDATE SET
            window_ms = excluded.window_ms,
            window_start = CASE WHEN window_start + ? <= ? THEN ? ELSE window_start END,
            count = CASE WHEN window_start + ? <= ? THEN 1 WHEN count < ? THEN count + 1 ELSE count END,
            allowed = CASE WHEN window_start + ? <= ? THEN 1 WHEN count < ? THEN 1 ELSE 0 END
          RETURNING window_start, count, allowed`,
        params: [key, now, windowMs, windowMs, now, now, windowMs, now, limit, windowMs, now, limit],
      });
      const row = rows[0];
      if (!row) throw new Error('storage: limit upsert returned no row');
      return {
        allowed: Number(row['allowed']) === 1,
        count: Number(row['count']),
        resetAt: Number(row['window_start']) + windowMs,
      };
    },
    async acquire(key, max, ttlMs, now) {
      posInt(max, 'max');
      posInt(ttlMs, 'ttlMs');
      const leaseId = newLeaseId('lse');
      // One batch (one write transaction): drop expired leases, then insert only while below the cap.
      const res = await driver.batch([
        { sql: 'DELETE FROM limit_leases WHERE key = ? AND expires_at <= ?', params: [key, now] },
        {
          sql: 'INSERT INTO limit_leases (id, key, expires_at) SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM limit_leases WHERE key = ?) < ?',
          params: [leaseId, key, now + ttlMs, key, max],
        },
      ]);
      const acquired = (res[1]?.changes ?? 0) > 0;
      const held = await count(key, now);
      return acquired ? { acquired, leaseId, held } : { acquired, held };
    },
    async release(key, leaseId) {
      await driver.run({ sql: 'DELETE FROM limit_leases WHERE key = ? AND id = ?', params: [key, leaseId] });
    },
    async setBackoff(key, until) {
      if (!Number.isSafeInteger(until)) throw new StorageError('invalid', 'until must be an integer');
      await driver.run({
        sql: 'INSERT INTO limit_backoff (key, until) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET until = MAX(until, excluded.until)',
        params: [key, until],
      });
    },
    async purge(now, max) {
      posInt(max, 'max');
      const res = await driver.batch([
        {
          sql: 'DELETE FROM limit_windows WHERE key IN (SELECT key FROM limit_windows WHERE window_start + window_ms <= ? LIMIT ?)',
          params: [now, max],
        },
        {
          sql: 'DELETE FROM limit_leases WHERE id IN (SELECT id FROM limit_leases WHERE expires_at <= ? LIMIT ?)',
          params: [now, max],
        },
        {
          sql: 'DELETE FROM limit_backoff WHERE key IN (SELECT key FROM limit_backoff WHERE until <= ? LIMIT ?)',
          params: [now, max],
        },
        ...(alsoPurge === undefined ? [] : alsoPurge(now, max)),
      ]);
      return res.reduce((n, r) => n + r.changes, 0);
    },
    async backoffUntil(key, now) {
      const rows = await driver.all({ sql: 'SELECT until FROM limit_backoff WHERE key = ?', params: [key] });
      const until = rows[0] ? Number(rows[0]['until']) : undefined;
      return until !== undefined && until > now ? until : undefined;
    },
  };
}
