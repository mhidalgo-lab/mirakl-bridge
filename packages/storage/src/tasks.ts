// SPDX-License-Identifier: Apache-2.0
// MCP task records of the team server (ADR-0030). A task is bound to the person, token, grant, workspace and access
// scope that created it; every read and change filters on all of them. Status changes are compare-and-swap: each is one
// UPDATE guarded on `status = 'working'`, so terminal states are final and of two writers one wins. A running task
// holds a lease it renews; the renewal also checks that the access still exists, and a lease that lapsed is reported
// as failed. Rows hold a sealed result, are never exported and are deleted when they expire.
import {
  type NewAuditRecord,
  type SealedSecret,
  type SqlDriver,
  type SqlRow,
  type SqlStatement,
  type SqlValue,
  StorageError,
} from './types.ts';

export type TaskRecordStatus = 'working' | 'completed' | 'failed' | 'cancelled';

/** Who a task belongs to. All five must match for any read or change by a caller. */
export interface TaskOwner {
  readonly userId: string;
  readonly tokenId: string;
  readonly workspaceId: string;
  readonly grantId: string;
  /** Hash of what the caller could reach when the task was made: a changed access hides the task. */
  readonly scope: string;
}

export interface NewTaskRecord extends TaskOwner {
  readonly id: string;
  readonly tool: string;
  readonly statusMessage: string;
  readonly expiresAt: number;
  readonly leaseExpiresAt: number;
}

export interface TaskRecord extends NewTaskRecord {
  readonly status: TaskRecordStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** Only on a completed task. */
  readonly result?: SealedSecret;
}

export interface TaskCaps {
  /** Tasks one person may have running (with a live lease), across processes. */
  readonly running: number;
  /** Unexpired task records one person may have. */
  readonly stored: number;
}

/**
 * The Mirakl credential a running task reads with: its id and the ciphertext of the secret it started with. The process
 * doing the work holds it; it is not stored. A replaced secret has a new ciphertext, a re-wrapped one (rekey) keeps it.
 */
export interface TaskCredential {
  readonly id: string;
  readonly ct: string;
}

/** A result is only stored with the credential it was read with, to check it is still the one in use. */
export type TaskEnd = { readonly statusMessage: string } & (
  | { readonly status: 'completed'; readonly result: SealedSecret; readonly credential: TaskCredential }
  | { readonly status: 'failed' }
);

export type TaskBeat =
  /** The lease was renewed. */
  | 'running'
  /** The task is no longer running (cancelled, failed, expired): stop the work. */
  | 'settled'
  /** The token, grant, user or credential behind it is gone, revoked, disabled or replaced: the task was failed now. */
  | 'access-ended';

export interface TaskStoreRecords {
  create(
    input: NewTaskRecord,
    now: number,
    caps: TaskCaps,
    audit: NewAuditRecord,
  ): Promise<'created' | 'running-cap' | 'stored-cap'>;
  /**
   * The task of this owner, or undefined (unknown, foreign, expired). A working task whose lease lapsed is first
   * changed to failed with `lapsedMessage`, with the audit row `lapsedAudit` in the same batch.
   */
  get(
    id: string,
    owner: TaskOwner,
    now: number,
    lapsed: { readonly message: string; audit(record: TaskRecord): NewAuditRecord },
  ): Promise<TaskRecord | undefined>;
  /** Renews the lease of a running task while its access holds. `message` replaces the status message. */
  beat(
    id: string,
    now: number,
    leaseExpiresAt: number,
    credential: TaskCredential,
    accessEndedMessage: string,
    message?: string,
  ): Promise<TaskBeat>;
  /**
   * `working` to `completed` or `failed`, only while the lease is live; a result is stored only while the access
   * holds. False when another change came first.
   */
  finish(id: string, end: TaskEnd, now: number): Promise<boolean>;
  /** `working` to `cancelled`, with its audit row. 'terminal': already ended (nothing changes). */
  cancel(
    id: string,
    owner: TaskOwner,
    now: number,
    message: string,
    audit: (record: TaskRecord) => NewAuditRecord,
  ): Promise<'cancelled' | 'terminal' | 'missing'>;
  /** Deletes up to `max` expired records. */
  purge(now: number, max: number): Promise<number>;
}

export const taskPurgeStatement = (now: number, max: number): SqlStatement => ({
  sql: 'DELETE FROM tasks WHERE id IN (SELECT id FROM tasks WHERE expires_at <= ? LIMIT ?)',
  params: [now, max],
});

/**
 * The token, user, grant and credential still allow the work of the row. Parameters: {@link accessParams}. The
 * credential must be the one the workspace (or, on a personal workspace, the grant) uses now, with the same secret.
 */
const ACCESS_HOLDS = `EXISTS (SELECT 1 FROM tokens t, users u, grants g, workspaces w, credentials c
  WHERE t.id = tasks.token_id AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > ?)
  AND u.id = tasks.user_id AND t.user_id = u.id AND u.disabled_at IS NULL
  AND g.id = tasks.grant_id AND g.user_id = u.id AND g.workspace_id = tasks.workspace_id AND w.id = g.workspace_id
  AND c.id = ? AND json_extract(c.sealed, '$.ct') = ?
  AND c.id = CASE WHEN w.mode = 'personal' THEN g.credential_id ELSE w.credential_id END)`;

const accessParams = (now: number, c: TaskCredential): SqlValue[] => [now, c.id, c.ct];

const COLUMNS =
  'id, user_id, token_id, workspace_id, grant_id, scope, tool, status, status_message, created_at, updated_at, expires_at, lease_expires_at, result';

function mapTask(r: SqlRow): TaskRecord {
  const result = r['result'];
  return {
    id: String(r['id']),
    userId: String(r['user_id']),
    tokenId: String(r['token_id']),
    workspaceId: String(r['workspace_id']),
    grantId: String(r['grant_id']),
    scope: String(r['scope']),
    tool: String(r['tool']),
    status: String(r['status']) as TaskRecordStatus,
    statusMessage: String(r['status_message']),
    createdAt: Number(r['created_at']),
    updatedAt: Number(r['updated_at']),
    expiresAt: Number(r['expires_at']),
    leaseExpiresAt: Number(r['lease_expires_at']),
    ...(typeof result === 'string' ? { result: JSON.parse(result) as SealedSecret } : {}),
  };
}

const owned = (id: string, o: TaskOwner): { sql: string; params: SqlValue[] } => ({
  sql: 'id = ? AND user_id = ? AND token_id = ? AND workspace_id = ? AND grant_id = ? AND scope = ?',
  params: [id, o.userId, o.tokenId, o.workspaceId, o.grantId, o.scope],
});

export function createTaskRecords(
  driver: SqlDriver,
  /** An audit insert that applies only when the statement before it changed a row. */
  auditIfChanged: (a: NewAuditRecord) => SqlStatement,
): TaskStoreRecords {
  async function read(id: string, owner: TaskOwner, now: number): Promise<TaskRecord | undefined> {
    const g = owned(id, owner);
    const rows = await driver.all({
      sql: `SELECT ${COLUMNS} FROM tasks WHERE ${g.sql} AND expires_at > ?`,
      params: [...g.params, now],
    });
    return rows[0] ? mapTask(rows[0]) : undefined;
  }

  return {
    async create(input, now, caps, audit) {
      for (const n of [caps.running, caps.stored])
        if (!Number.isSafeInteger(n) || n < 1) throw new StorageError('invalid', 'tasks.caps');
      const running = `(SELECT COUNT(*) FROM tasks WHERE user_id = ? AND status = 'working' AND lease_expires_at > ? AND expires_at > ?)`;
      const stored = '(SELECT COUNT(*) FROM tasks WHERE user_id = ? AND expires_at > ?)';
      const res = await driver.batch([
        taskPurgeStatement(now, 100),
        {
          sql: `INSERT INTO tasks (id, user_id, token_id, workspace_id, grant_id, scope, tool, status, status_message, created_at, updated_at, expires_at, lease_expires_at)
            SELECT ?, ?, ?, ?, ?, ?, ?, 'working', ?, ?, ?, ?, ? WHERE ${running} < ? AND ${stored} < ?`,
          params: [
            input.id,
            input.userId,
            input.tokenId,
            input.workspaceId,
            input.grantId,
            input.scope,
            input.tool,
            input.statusMessage,
            now,
            now,
            input.expiresAt,
            input.leaseExpiresAt,
            input.userId,
            now,
            now,
            caps.running,
            input.userId,
            now,
            caps.stored,
          ],
        },
        auditIfChanged(audit),
      ]);
      if ((res[1]?.changes ?? 0) > 0) return 'created';
      const [row] = await driver.all({
        sql: `SELECT ${running} AS n`,
        params: [input.userId, now, now],
      });
      return Number(row?.['n'] ?? 0) >= caps.running ? 'running-cap' : 'stored-cap';
    },

    async get(id, owner, now, lapsed) {
      const row = await read(id, owner, now);
      if (row === undefined || row.status !== 'working' || row.leaseExpiresAt > now) return row;
      await driver.batch([
        {
          sql: `UPDATE tasks SET status = 'failed', status_message = ?, updated_at = ? WHERE id = ? AND status = 'working' AND lease_expires_at <= ?`,
          params: [lapsed.message, now, id, now],
        },
        auditIfChanged(lapsed.audit(row)),
      ]);
      return read(id, owner, now);
    },

    async beat(id, now, leaseExpiresAt, credential, accessEndedMessage, message) {
      const [renewed, ended] = await driver.batch([
        {
          sql: `UPDATE tasks SET lease_expires_at = ?, updated_at = CASE WHEN ? IS NULL THEN updated_at ELSE ? END,
              status_message = COALESCE(?, status_message)
            WHERE id = ? AND status = 'working' AND lease_expires_at > ? AND expires_at > ? AND ${ACCESS_HOLDS}`,
          params: [
            leaseExpiresAt,
            message ?? null,
            now,
            message ?? null,
            id,
            now,
            now,
            ...accessParams(now, credential),
          ],
        },
        {
          sql: `UPDATE tasks SET status = 'failed', status_message = ?, updated_at = ?
            WHERE id = ? AND status = 'working' AND NOT ${ACCESS_HOLDS}`,
          params: [accessEndedMessage, now, id, ...accessParams(now, credential)],
        },
      ]);
      if ((renewed?.changes ?? 0) > 0) return 'running';
      return (ended?.changes ?? 0) > 0 ? 'access-ended' : 'settled';
    },

    async finish(id, end, now) {
      const done = end.status === 'completed' ? end : undefined;
      const res = await driver.run({
        sql: `UPDATE tasks SET status = ?, status_message = ?, result = ?, updated_at = ?
          WHERE id = ? AND status = 'working' AND lease_expires_at > ? AND expires_at > ?${done ? ` AND ${ACCESS_HOLDS}` : ''}`,
        params: [
          end.status,
          end.statusMessage,
          done ? JSON.stringify(done.result) : null,
          now,
          id,
          now,
          now,
          ...(done ? accessParams(now, done.credential) : []),
        ],
      });
      return res.changes > 0;
    },

    async cancel(id, owner, now, message, audit) {
      const row = await read(id, owner, now);
      if (row === undefined) return 'missing';
      const g = owned(id, owner);
      const res = await driver.batch([
        {
          sql: `UPDATE tasks SET status = 'cancelled', status_message = ?, updated_at = ? WHERE ${g.sql} AND status = 'working'`,
          params: [message, now, ...g.params],
        },
        auditIfChanged(audit(row)),
      ]);
      return (res[0]?.changes ?? 0) > 0 ? 'cancelled' : 'terminal';
    },

    async purge(now, max) {
      if (!Number.isSafeInteger(max) || max < 1) throw new StorageError('invalid', 'tasks.purge max');
      return (await driver.run(taskPurgeStatement(now, max))).changes;
    },
  };
}
