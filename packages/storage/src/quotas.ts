// SPDX-License-Identifier: Apache-2.0
// Per-grant quotas and their counters (ADR-0028). A quota bounds tool calls and upstream Mirakl requests per UTC day
// and UTC month. One row per grant and day; a month is the sum of its days. The check-and-charge is one statement, so
// it holds across processes and Worker isolates, like the limits of `limits.ts`. Counts and ids only.

import {
  type NewAuditRecord,
  type SqlDriver,
  type SqlStatement,
  type SqlValue,
  StorageError,
} from './types.ts';

export const QUOTA_FIELDS = ['callsPerDay', 'callsPerMonth', 'upstreamPerDay', 'upstreamPerMonth'] as const;
export type QuotaField = (typeof QUOTA_FIELDS)[number];

/** The largest quota that can be set. */
export const MAX_QUOTA = 1_000_000_000;

/** The default a workspace gives each of its grants. An absent field is no quota. */
export type QuotaSettings = { readonly [F in QuotaField]?: number };
/** A grant's override: absent inherits the workspace's default, `unlimited` lifts it for this person. */
export type GrantQuotaSettings = { readonly [F in QuotaField]?: number | 'unlimited' };
/** A change to stored settings, field by field: absent keeps, `null` removes. */
export type QuotaPatch<S> = { readonly [F in keyof S]?: S[F] | null };

const isQuota = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= MAX_QUOTA;

/**
 * Checks settings (or a patch of them) before they are stored. `unlimited` only where an override can be lifted.
 */
export function checkQuotas(
  value: object,
  field: string,
  allow: { readonly unlimited?: boolean; readonly removal?: boolean },
): void {
  for (const [key, v] of Object.entries(value)) {
    const ok =
      (QUOTA_FIELDS as readonly string[]).includes(key) &&
      (isQuota(v) ||
        (allow.unlimited === true && v === 'unlimited') ||
        (allow.removal === true && v === null));
    if (!ok) throw new StorageError('invalid', `${field} is outside its allowed values`);
  }
}

/** A stored `quotas` column. A damaged value throws: a quota that cannot be read is never treated as absent. */
export function parseQuotas<S extends GrantQuotaSettings>(text: string, unlimited: boolean): S {
  const value = JSON.parse(text) as unknown;
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('storage row: quotas is not an object');
  checkQuotas(value, 'quotas', { unlimited });
  return value as S;
}

/** The quotas that apply to a grant: the override wins, field by field. Empty when none is set. */
export function effectiveQuotas(
  workspace: QuotaSettings | undefined,
  grant: GrantQuotaSettings | undefined,
): QuotaSettings {
  const out: { -readonly [F in QuotaField]?: number } = {};
  for (const field of QUOTA_FIELDS) {
    const own = grant?.[field];
    const value = own === undefined ? workspace?.[field] : own;
    if (value !== undefined && value !== 'unlimited') out[field] = value;
  }
  return out;
}

const DAY_MS = 86_400_000;

/** The UTC calendar periods `now` is in (epoch milliseconds). */
export function quotaPeriods(now: number): {
  readonly day: number;
  readonly nextDay: number;
  readonly month: number;
  readonly nextMonth: number;
} {
  const d = new Date(now);
  const day = Math.floor(now / DAY_MS) * DAY_MS;
  return {
    day,
    nextDay: day + DAY_MS,
    month: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1),
    nextMonth: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1),
  };
}

export interface QuotaCounts {
  readonly callsDay: number;
  readonly callsMonth: number;
  readonly upstreamDay: number;
  readonly upstreamMonth: number;
}

export const NO_USAGE: QuotaCounts = Object.freeze({
  callsDay: 0,
  callsMonth: 0,
  upstreamDay: 0,
  upstreamMonth: 0,
});

export type QuotaCharge =
  /** `usage` includes this charge; `day` is the row to settle against. */
  { readonly charged: true; readonly day: number; readonly usage: QuotaCounts } | { readonly charged: false };

export interface QuotaStore {
  /**
   * Counts one tool call and reserves `reserve` upstream requests for it, only while every quota in `limits` has room
   * (calls below the limit; used plus reserved within the upstream limit). One atomic statement.
   */
  charge(grantId: string, limits: QuotaSettings, reserve: number, now: number): Promise<QuotaCharge>;
  /**
   * Replaces a reservation with what the call really made: adds `delta` (may be negative) to the day's upstream count,
   * in the same batch as the call's audit row when one is given (one storage round trip).
   */
  settle(grantId: string, day: number, delta: number, audit?: NewAuditRecord): Promise<void>;
  /** The counts of up to 100 grants in the current periods, in one query. Grants with no row are absent. */
  usage(grantIds: readonly string[], now: number): Promise<ReadonlyMap<string, QuotaCounts>>;
}

/** Counters of past months decide nothing any more. */
export const quotaPurgeStatement = (now: number, max: number): SqlStatement => ({
  sql: 'DELETE FROM quota_usage WHERE rowid IN (SELECT rowid FROM quota_usage WHERE day < ? LIMIT ?)',
  params: [quotaPeriods(now).month, max],
});

export function createQuotaStore(
  driver: SqlDriver,
  auditStatement: (a: NewAuditRecord) => SqlStatement,
): QuotaStore {
  return {
    async charge(grantId, limits, reserve, now) {
      if (!Number.isSafeInteger(reserve) || reserve < 0)
        throw new StorageError('invalid', 'reserve must be a whole number');
      const p = quotaPeriods(now);
      const dayOf = (column: 'calls' | 'upstream') =>
        `COALESCE((SELECT ${column} FROM quota_usage WHERE grant_id = ? AND day = ?), 0)`;
      const monthOf = (column: 'calls' | 'upstream') =>
        `(SELECT COALESCE(SUM(${column}), 0) FROM quota_usage WHERE grant_id = ? AND day >= ?)`;
      const conditions: string[] = [];
      const params: SqlValue[] = [];
      const need = (sql: string, since: number, ...rest: number[]) => {
        conditions.push(sql);
        params.push(grantId, since, ...rest);
      };
      if (limits.callsPerDay !== undefined) need(`${dayOf('calls')} < ?`, p.day, limits.callsPerDay);
      if (limits.callsPerMonth !== undefined) need(`${monthOf('calls')} < ?`, p.month, limits.callsPerMonth);
      // A call that reserves nothing (a tool that reads nothing upstream) is never stopped by the upstream quotas.
      if (reserve > 0 && limits.upstreamPerDay !== undefined)
        need(`${dayOf('upstream')} + ? <= ?`, p.day, reserve, limits.upstreamPerDay);
      if (reserve > 0 && limits.upstreamPerMonth !== undefined)
        need(`${monthOf('upstream')} + ? <= ?`, p.month, reserve, limits.upstreamPerMonth);
      const earlier = (column: 'calls' | 'upstream') =>
        `(SELECT COALESCE(SUM(${column}), 0) FROM quota_usage WHERE grant_id = ? AND day >= ? AND day < ?)`;
      const rows = await driver.all({
        sql: `INSERT INTO quota_usage (grant_id, day, calls, upstream) SELECT ?, ?, 1, ?
          WHERE ${conditions.length === 0 ? '1' : conditions.join(' AND ')}
          ON CONFLICT (grant_id, day) DO UPDATE SET calls = calls + 1, upstream = upstream + excluded.upstream
          RETURNING calls, upstream, ${earlier('calls')} AS calls_before, ${earlier('upstream')} AS upstream_before`,
        params: [grantId, p.day, reserve, ...params, grantId, p.month, p.day, grantId, p.month, p.day],
      });
      const row = rows[0];
      if (!row) return { charged: false };
      const callsDay = Number(row['calls']);
      const upstreamDay = Number(row['upstream']);
      return {
        charged: true,
        day: p.day,
        usage: {
          callsDay,
          callsMonth: callsDay + Number(row['calls_before']),
          upstreamDay,
          upstreamMonth: upstreamDay + Number(row['upstream_before']),
        },
      };
    },

    async settle(grantId, day, delta, audit) {
      if (!Number.isSafeInteger(delta)) throw new StorageError('invalid', 'delta must be a whole number');
      const update: SqlStatement = {
        sql: 'UPDATE quota_usage SET upstream = MAX(0, upstream + ?) WHERE grant_id = ? AND day = ?',
        params: [delta, grantId, day],
      };
      await driver.batch(audit === undefined ? [update] : [auditStatement(audit), update]);
    },

    async usage(grantIds, now) {
      const wanted = [...new Set(grantIds)].slice(0, 100);
      const out = new Map<string, QuotaCounts>();
      if (wanted.length === 0) return out;
      const p = quotaPeriods(now);
      const rows = await driver.all({
        sql: `SELECT grant_id, SUM(CASE WHEN day = ? THEN calls ELSE 0 END) AS calls_day, SUM(calls) AS calls_month,
            SUM(CASE WHEN day = ? THEN upstream ELSE 0 END) AS upstream_day, SUM(upstream) AS upstream_month
          FROM quota_usage WHERE grant_id IN (${wanted.map(() => '?').join(', ')}) AND day >= ? GROUP BY grant_id`,
        params: [p.day, p.day, ...wanted, p.month],
      });
      for (const r of rows)
        out.set(String(r['grant_id']), {
          callsDay: Number(r['calls_day']),
          callsMonth: Number(r['calls_month']),
          upstreamDay: Number(r['upstream_day']),
          upstreamMonth: Number(r['upstream_month']),
        });
      return out;
    },
  };
}
