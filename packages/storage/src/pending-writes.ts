// SPDX-License-Identifier: Apache-2.0
// The pending-write store (ADR-0024): what a person decides on before a write is sent, and the two daily allowances
// approved writes are charged to. Every state change is ONE batch (one write transaction on SQLite and D1), guarded so
// that a statement applies only when the one before it did: the batch asks SQLite's `changes()` of the previous
// statement. The audit row of a change is part of the same batch, so a failing audit insert rolls the change back (the
// intent row of a claim is what makes the send fail closed).
import { mapPendingWrite, PENDING_WRITE_COLS, selectCols } from './rows.ts';
import {
  type NewAuditRecord,
  type NewPendingWrite,
  type PendingClaim,
  type PendingDecision,
  type PendingWriteRecord,
  type PendingWriteScope,
  type PendingWriteStore,
  type SqlDriver,
  type SqlRow,
  type SqlStatement,
  type SqlValue,
  StorageError,
  type WriteLimits,
} from './types.ts';

export const DAY_MS: number = 24 * 60 * 60_000;
/** A write that ended (or expired) this long ago is deleted. */
export const ENDED_RETENTION_MS: number = DAY_MS;
/**
 * The SET clause that removes the preview and the request of a pending write (ADR-0024): the only columns that hold
 * text from the marketplace or from the agent. Applied as soon as a write is declined or done, by the purge once it
 * expired, and by erasure to one that is being sent. What stays (ids, tool, operation, fingerprint, targets, state and
 * outcome) is what the audit, the one-attempt rule and a later call with the approval id need.
 */
export const CLEAR_TEXT =
  "summary = '', changes_json = '[]', confirmations_json = '[]', notes_json = '[]', request_json = 'null'";
/** The workspace, grant and token of a pending write still allow writes (ADR-0024); the token is live. One parameter: now. */
const STILL_WRITABLE = ` AND EXISTS (SELECT 1 FROM workspaces w, grants gr, tokens t
  WHERE w.id = pending_writes.workspace_id AND w.writes = 1 AND w.writes_experimental = 1
  AND gr.id = pending_writes.grant_id AND gr.workspace_id = w.id AND gr.writes = 1
  AND t.id = pending_writes.token_id AND t.writes = 1 AND t.revoked_at IS NULL
  AND (t.expires_at IS NULL OR t.expires_at > ?))`;

const HEX32 = /^[0-9a-f]{32}$/;

/** Limit-window keys (shared `limit_windows` table): per grant per day, and per deployment per day. */
export const grantWindowKey = (grantId: string): string => `wg:${grantId}`;
export const DEPLOYMENT_WINDOW_KEY = 'wd:';

interface Guard {
  readonly sql: string;
  readonly params: readonly SqlValue[];
}

export interface PendingWriteDeps {
  readonly driver: SqlDriver;
  readonly write: (
    statements: readonly SqlStatement[],
    o?: { audit?: NewAuditRecord | undefined; guard?: Guard | undefined; fk?: 'create' | 'delete' },
  ) => Promise<ReadonlyArray<{ readonly changes: number }>>;
  readonly auditStatement: (a: NewAuditRecord, guard: Guard | undefined) => SqlStatement;
  readonly mapDbError: (e: unknown, fk: 'create' | 'delete' | undefined) => unknown;
}

function invalid(message: string): never {
  throw new StorageError('invalid', message);
}

const PREVIOUS_APPLIED: Guard = { sql: 'changes() > 0', params: [] };

export function createPendingWriteStore(deps: PendingWriteDeps): PendingWriteStore {
  const { driver, write, auditStatement, mapDbError } = deps;

  /** `id` belongs to the asking person (and token and workspace, when given). */
  const owned = (id: string, scope: PendingWriteScope, alias = ''): Guard => {
    const a = alias === '' ? '' : `${alias}.`;
    const parts = [`${a}id = ?`, `${a}user_id = ?`];
    const params: SqlValue[] = [id, scope.userId];
    if (scope.tokenId !== undefined) {
      parts.push(`${a}token_id = ?`);
      params.push(scope.tokenId);
    }
    if (scope.workspaceId !== undefined) {
      parts.push(`${a}workspace_id = ?`);
      params.push(scope.workspaceId);
    }
    return { sql: parts.join(' AND '), params };
  };

  async function read(id: string, scope: PendingWriteScope): Promise<PendingWriteRecord | undefined> {
    if (!HEX32.test(id)) return undefined;
    const g = owned(id, scope);
    const rows = await driver.all({
      sql: `SELECT ${selectCols(PENDING_WRITE_COLS)} FROM pending_writes WHERE ${g.sql}`,
      params: g.params,
    });
    const row = rows[0];
    return row ? mapPendingWrite(row) : undefined;
  }

  async function run(
    statements: readonly SqlStatement[],
  ): Promise<ReadonlyArray<{ readonly changes: number }>> {
    try {
      return await driver.batch(statements);
    } catch (e) {
      throw mapDbError(e, undefined);
    }
  }

  /** The window of `key` has room for one more hit at `now` (absent or expired windows have). */
  const room = (key: string, limit: number, now: number): Guard => ({
    sql: `NOT EXISTS (SELECT 1 FROM limit_windows WHERE key = ? AND window_start + window_ms > ? AND count >= ?)`,
    params: [key, now, limit],
  });

  /** One hit on a daily window, applied only when the statement before it did (same rules as `limits.hit`). */
  const charge = (key: string, now: number): SqlStatement => ({
    sql: `INSERT INTO limit_windows (key, window_start, count, allowed, window_ms) SELECT ?, ?, 1, 1, ? WHERE changes() > 0
      ON CONFLICT (key) DO UPDATE SET
        window_ms = excluded.window_ms,
        window_start = CASE WHEN window_start + window_ms <= ? THEN ? ELSE window_start END,
        count = CASE WHEN window_start + window_ms <= ? THEN 1 ELSE count + 1 END,
        allowed = 1`,
    params: [key, now, DAY_MS, now, now, now],
  });

  const checkLimits = (l: WriteLimits): void => {
    for (const n of [l.grant, l.deployment])
      if (n !== undefined && !(Number.isSafeInteger(n) && n >= 1)) invalid('writes.limit');
  };

  return {
    async create(input: NewPendingWrite, now, opts) {
      if (!HEX32.test(input.id)) invalid('pendingWrites.id');
      if (!Number.isSafeInteger(opts.maxPending) || opts.maxPending < 1) invalid('pendingWrites.maxPending');
      const values: SqlValue[] = [
        input.id,
        input.userId,
        input.tokenId,
        input.workspaceId,
        input.grantId,
        input.tool,
        input.connection,
        input.operation,
        input.fingerprint,
        input.summary,
        JSON.stringify(input.changes),
        JSON.stringify(input.confirmations),
        JSON.stringify(input.notes),
        JSON.stringify(input.targets),
        JSON.stringify(input.request),
        now,
        input.expiresAt,
      ];
      const cap: Guard = {
        sql: `(SELECT COUNT(*) FROM pending_writes WHERE user_id = ? AND status = 'pending' AND expires_at > ?) < ?`,
        params: [input.userId, now, opts.maxPending],
      };
      // The proposer must still be allowed in: an erasure or a revocation can land while its request is running.
      const access: Guard = {
        sql: `EXISTS (SELECT 1 FROM grants gr, tokens t
          WHERE gr.id = ? AND gr.user_id = ? AND gr.workspace_id = ?
          AND t.id = ? AND t.user_id = ? AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > ?))`,
        params: [input.grantId, input.userId, input.workspaceId, input.tokenId, input.userId, now],
      };
      const guard: Guard = { sql: `${cap.sql} AND ${access.sql}`, params: [...cap.params, ...access.params] };
      const [res] = await write(
        [
          {
            sql: `INSERT INTO pending_writes (id, user_id, token_id, workspace_id, grant_id, tool, connection, operation, fingerprint, summary, changes_json, confirmations_json, notes_json, targets_json, request_json, status, created_at, expires_at)
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ? WHERE ${guard.sql}`,
            params: [...values, ...guard.params],
          },
        ],
        { audit: opts.audit, guard },
      );
      if (!res?.changes) {
        // Asked only after a refusal, to say which of the two it was.
        const [row] = await driver.all({ sql: `SELECT ${access.sql} AS allowed`, params: access.params });
        throw new StorageError('conflict', Number(row?.['allowed']) === 1 ? 'pending-cap' : 'access-ended');
      }
      return (await read(input.id, { userId: input.userId })) as PendingWriteRecord;
    },

    get: (id, scope) => read(id, scope),

    async listPending(userId, now, limit = 50) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) invalid('pendingWrites.limit');
      const rows = await driver.all({
        sql: `SELECT ${selectCols(PENDING_WRITE_COLS)} FROM pending_writes
          WHERE user_id = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at DESC, id DESC LIMIT ?`,
        params: [userId, now, limit],
      });
      return rows.map((r: SqlRow) => mapPendingWrite(r));
    },

    async decide(id, scope, decision, via, now, limits, opts) {
      if (!HEX32.test(id)) return 'not_pending';
      const g = owned(id, scope);
      if (decision === 'decline') {
        const res = await run([
          {
            sql: `UPDATE pending_writes SET status = 'declined', ended_at = ?, ${CLEAR_TEXT} WHERE ${g.sql} AND status = 'pending'`,
            params: [now, ...g.params],
          },
          ...(opts?.audit ? [auditStatement(opts.audit, PREVIOUS_APPLIED)] : []),
        ]);
        return (res[0]?.changes ?? 0) > 0 ? 'ok' : 'not_pending';
      }
      checkLimits(limits);
      const guards: Guard[] = [];
      if (limits.grant !== undefined) guards.push(room(grantWindowKey(limits.grantId), limits.grant, now));
      if (limits.deployment !== undefined) guards.push(room(DEPLOYMENT_WINDOW_KEY, limits.deployment, now));
      const rooms = guards.map((x) => ` AND ${x.sql}`).join('');
      const res = await run([
        {
          // The switches must still allow writes when the person answers (an owner may have turned them off since
          // the change was proposed): otherwise nothing is approved and nothing is charged.
          sql: `UPDATE pending_writes SET status = 'approved', approved_via = ?, approved_at = ?
            WHERE ${g.sql} AND status = 'pending' AND expires_at > ?${rooms}${STILL_WRITABLE}`,
          params: [via, now, ...g.params, now, ...guards.flatMap((x) => x.params), now],
        },
        ...(limits.grant === undefined ? [] : [charge(grantWindowKey(limits.grantId), now)]),
        ...(limits.deployment === undefined ? [] : [charge(DEPLOYMENT_WINDOW_KEY, now)]),
        ...(opts?.audit ? [auditStatement(opts.audit, PREVIOUS_APPLIED)] : []),
      ]);
      if ((res[0]?.changes ?? 0) > 0) return 'ok';
      const now_ = await read(id, scope);
      if (now_ === undefined || now_.status !== 'pending' || now_.expiresAt <= now) return 'not_pending';
      const [open] = await driver.all({
        sql: `SELECT COUNT(*) AS n FROM pending_writes WHERE id = ?${STILL_WRITABLE}`,
        params: [id, now],
      });
      return Number(open?.['n'] ?? 0) > 0 ? 'limit' : ('writes_off' satisfies PendingDecision);
    },

    async claim(id, scope, fingerprint, now, opts) {
      if (!HEX32.test(id)) return 'not_approved';
      const g = owned(id, scope);
      const res = await run([
        {
          sql: `UPDATE pending_writes SET status = 'executing'
            WHERE ${g.sql} AND status = 'approved' AND expires_at > ? AND fingerprint = ?`,
          params: [...g.params, now, fingerprint],
        },
        auditStatement(opts.audit, PREVIOUS_APPLIED),
      ]);
      if ((res[0]?.changes ?? 0) > 0) {
        // The claim and its intent row are one batch; this only guards against an audit insert that applied nothing.
        if ((res[1]?.changes ?? 0) !== 1) throw new StorageError('conflict', 'intent-not-recorded');
        return 'claimed';
      }
      const row = await read(id, scope);
      let out: PendingClaim = 'not_approved';
      if (row?.status === 'approved') out = row.expiresAt <= now ? 'expired' : 'mismatch';
      return out;
    },

    async finish(id, scope, outcome, errorCode, now, opts) {
      if (!HEX32.test(id)) return false;
      const g = owned(id, scope);
      const res = await run([
        {
          sql: `UPDATE pending_writes SET status = 'done', outcome = ?, error_code = ?, ended_at = ?, ${CLEAR_TEXT}
            WHERE ${g.sql} AND status = 'executing'`,
          params: [outcome, errorCode, now, ...g.params],
        },
        ...(opts?.audit ? [auditStatement(opts.audit, PREVIOUS_APPLIED)] : []),
      ]);
      return (res[0]?.changes ?? 0) > 0;
    },

    async purge(now, max) {
      if (!Number.isSafeInteger(max) || max < 1) invalid('pendingWrites.purge max');
      const [, res] = await run([
        // Expiry is not an event, so nothing else clears a write nobody answered or sent. Every one, not a batch:
        // there are only as many as were proposed since the last run.
        {
          sql: `UPDATE pending_writes SET ${CLEAR_TEXT}
            WHERE ended_at IS NULL AND expires_at <= ? AND request_json <> 'null'`,
          params: [now],
        },
        {
          sql: `DELETE FROM pending_writes WHERE id IN (
            SELECT id FROM pending_writes
            WHERE ended_at < ? OR (ended_at IS NULL AND expires_at < ?) LIMIT ?)`,
          params: [now - ENDED_RETENTION_MS, now - ENDED_RETENTION_MS, max],
        },
      ]);
      return res?.changes ?? 0;
    },

    async remaining(limits, now) {
      checkLimits(limits);
      const keys: string[] = [];
      if (limits.grant !== undefined) keys.push(grantWindowKey(limits.grantId));
      if (limits.deployment !== undefined) keys.push(DEPLOYMENT_WINDOW_KEY);
      if (keys.length === 0) return {};
      const rows = await driver.all({
        sql: `SELECT key, count FROM limit_windows WHERE key IN (${keys.map(() => '?').join(', ')}) AND window_start + window_ms > ?`,
        params: [...keys, now],
      });
      const used = new Map(rows.map((r) => [String(r['key']), Number(r['count'])]));
      const left = (key: string, limit: number): number => Math.max(0, limit - (used.get(key) ?? 0));
      return {
        ...(limits.grant === undefined ? {} : { grant: left(grantWindowKey(limits.grantId), limits.grant) }),
        ...(limits.deployment === undefined
          ? {}
          : { deployment: left(DEPLOYMENT_WINDOW_KEY, limits.deployment) }),
      };
    },
  };
}
