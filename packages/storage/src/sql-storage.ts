// SPDX-License-Identifier: Apache-2.0
// Every query of the `Storage` interface, written once in SQLite dialect over a `SqlDriver`. Mutations are one batch
// each (atomic); with `MutationOptions.audit` the audit row is the first statement of that batch.

import { decodeCursor, encodeCursor, pageLimit } from './cursor.ts';
import { newId, secureRandom } from './ids.ts';
import { createLimitStore } from './limits.ts';
import { MIGRATIONS, MIGRATIONS_TABLE, migrationBatch } from './migrations.ts';
import { createOAuthStore } from './oauth.ts';
import { CLEAR_TEXT, createPendingWriteStore } from './pending-writes.ts';
import { checkQuotas, createQuotaStore, quotaPurgeStatement } from './quotas.ts';
import {
  ACCESS_SELECT,
  AUDIT_COLS,
  CREDENTIAL_COLS,
  GRANT_COLS,
  IDENTITY_COLS,
  INSTANCE_COLS,
  mapAccess,
  mapAudit,
  mapCredential,
  mapGrant,
  mapIdentity,
  mapInstance,
  mapSession,
  mapToken,
  mapUser,
  mapWorkspace,
  SESSION_COLS,
  selectCols,
  subRow,
  TOKEN_COLS,
  USER_COLS,
  WORKSPACE_COLS,
} from './rows.ts';
import { createTaskRecords, taskPurgeStatement } from './tasks.ts';
import {
  type AccessRow,
  type AccountWorkspace,
  type AuditRecord,
  type ConfigChanges,
  type CredentialRecord,
  type CredentialValidation,
  type GrantRecord,
  type IdentityRecord,
  type InstanceRecord,
  type MutationOptions,
  type NewAuditRecord,
  type NewGrant,
  type NewWorkspace,
  type Page,
  type PageRequest,
  type SealedSecret,
  type SqlDriver,
  type SqlRow,
  type SqlStatement,
  type SqlValue,
  type Storage,
  StorageError,
  type TokenKind,
  type TokenRecord,
  type UsageGroup,
  type UserRecord,
  type UserRole,
  type WorkspaceRecord,
} from './types.ts';

export interface SqlStorageOptions {
  /** Random bytes for ids; defaults to the platform CSPRNG. Injectable for tests. */
  readonly random?: (n: number) => Uint8Array;
  /** Called with every audit row once it is written (ADR-0040: a second copy outside the database). */
  readonly onAudit?: (row: NewAuditRecord) => void;
}

/** The `settings` row that holds the hash and expiry of the one-time bootstrap code (ADR-0021). */
export const BOOTSTRAP_KEY = 'bootstrap.code';
const LABEL = /^[a-z][a-z0-9_-]{0,31}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const ID = /^[a-z]{2,8}_[a-z0-9_]{1,64}$/;

function invalid(message: string): never {
  throw new StorageError('invalid', message);
}
function notFound(what: string): never {
  throw new StorageError('not-found', `${what} does not exist`);
}
function need(cond: boolean, message: string): void {
  if (!cond) invalid(message);
}
const RANK: Readonly<Record<UserRole, number>> = { owner: 3, admin: 2, member: 1 };
const PROVIDERS: ReadonlySet<string> = new Set(['google', 'github', 'oidc', 'cf-access']);
const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n);
const bit = (b: boolean): number => (b ? 1 : 0);

function checkGroups(groups: readonly string[], field: string): void {
  need(
    Array.isArray(groups) && groups.every((g) => typeof g === 'string' && g.length > 0 && g.length <= 64),
    field,
  );
}
/** A quota patch merged into the stored settings (RFC 7396: `null` removes a field); nothing left is NULL. */
const QUOTA_MERGE = `NULLIF(json_patch(COALESCE(quotas, '{}'), ?), '{}')`;
const quotaColumn = (quotas: object | undefined): string | null =>
  quotas === undefined || Object.keys(quotas).length === 0 ? null : JSON.stringify(quotas);
function checkShops(shops: readonly number[], field: string): void {
  need(Array.isArray(shops) && shops.length > 0 && shops.length <= 10_000 && shops.every(isInt), field);
}

/** Turns driver constraint errors into `StorageError`s naming our columns, never request values. */
function mapDbError(e: unknown, fk: 'create' | 'delete' | undefined): unknown {
  if (e instanceof StorageError) return e;
  const msg = e instanceof Error ? e.message : '';
  const unique = /UNIQUE constraint failed: ([A-Za-z0-9_.]+(?:, [A-Za-z0-9_.]+)*)/.exec(msg);
  if (unique) return new StorageError('conflict', `${unique[1]} is already in use`);
  if (/FOREIGN KEY constraint failed/.test(msg)) {
    return fk === 'delete'
      ? new StorageError('conflict', 'the record is still referenced')
      : new StorageError('not-found', 'a referenced record does not exist');
  }
  const notNull = /NOT NULL constraint failed: ([A-Za-z0-9_.]+)/.exec(msg);
  if (notNull) return new StorageError('invalid', `${notNull[1]} is required`);
  if (/CHECK constraint failed/.test(msg))
    return new StorageError('invalid', 'a field is outside its allowed values');
  return e;
}

interface Guard {
  readonly sql: string;
  readonly params: readonly SqlValue[];
}

function auditStatement(a: NewAuditRecord, guard: Guard | undefined): SqlStatement {
  const params: SqlValue[] = [
    a.at,
    a.kind,
    a.action,
    a.outcome,
    a.userId ?? null,
    a.tokenId ?? null,
    a.workspaceId ?? null,
    a.targetId ?? null,
    a.argNames === undefined ? null : JSON.stringify(a.argNames),
    a.errorCode ?? null,
    a.upstreamRequests ?? null,
    a.durationMs ?? null,
    a.requestId ?? null,
    a.passThrough === undefined ? null : bit(a.passThrough),
  ];
  return {
    sql: `INSERT INTO audit (at, kind, action, outcome, user_id, token_id, workspace_id, target_id, arg_names, error_code, upstream_requests, duration_ms, request_id, pass_through) SELECT ${params.map(() => '?').join(', ')}${guard ? ` WHERE ${guard.sql}` : ''}`,
    params: [...params, ...(guard?.params ?? [])],
    auditRow: a,
  };
}

/**
 * Tells `onAudit` of every audit row that was written, whichever path wrote it: after the statement or the whole batch
 * succeeded, and only when the row went in (a guarded insert may add none). The listener cannot fail a write.
 */
function watchAudit(driver: SqlDriver, onAudit: (row: NewAuditRecord) => void): SqlDriver {
  const tell = (statement: SqlStatement, changes: number | undefined): void => {
    if (statement.auditRow === undefined || !changes) return;
    try {
      onAudit(statement.auditRow);
    } catch {
      // the row is stored; a listener must not turn that into an error
    }
  };
  return {
    // An insert with RETURNING comes through here: a row back is a row written.
    async all(s) {
      const rows = await driver.all(s);
      tell(s, rows.length);
      return rows;
    },
    async run(s) {
      const result = await driver.run(s);
      tell(s, result.changes);
      return result;
    },
    async batch(statements) {
      const results = await driver.batch(statements);
      statements.forEach((s, i) => {
        tell(s, results[i]?.changes);
      });
      return results;
    },
    close: () => driver.close(),
  };
}

// ---- statements shared by the single-record writes and `config.apply` (ADR-0031) -------------------------------

type Sets = Array<[string, SqlValue]>;

function instanceInsert(
  rowId: string,
  input: { name: string; apiBase: string; tokenUrl?: string },
  now: number,
): SqlStatement {
  need(LABEL.test(input.name), 'instances.name');
  need(input.apiBase.length > 0 && input.apiBase.length <= 512, 'instances.apiBase');
  return {
    sql: 'INSERT INTO instances (id, name, api_base, token_url, created_at) VALUES (?, ?, ?, ?, ?)',
    params: [rowId, input.name, input.apiBase, input.tokenUrl ?? null, now],
  };
}

function credentialInsert(
  input: Omit<CredentialRecord, 'createdAt' | 'validation'> & { validation?: CredentialValidation },
  now: number,
): SqlStatement {
  need(ID.test(input.id), 'credentials.id');
  need(LABEL.test(input.name), 'credentials.name');
  need(input.hint.length <= 16, 'credentials.hint');
  need(isInt(input.sealed.kv), 'credentials.sealed');
  return {
    sql: `INSERT INTO credentials (${CREDENTIAL_COLS.join(', ')}, kv) VALUES (${CREDENTIAL_COLS.map(() => '?').join(', ')}, ?)`,
    params: [
      input.id,
      input.instanceId,
      input.name,
      input.role,
      input.authKind,
      input.clientId ?? null,
      JSON.stringify(input.sealed),
      input.hint,
      input.shopId ?? null,
      input.validation ? JSON.stringify(input.validation) : null,
      now,
      input.userId ?? null,
      input.sealed.kv,
    ],
  };
}

function workspaceInsert(wid: string, input: NewWorkspace, now: number): SqlStatement {
  need(SLUG.test(input.slug), 'workspaces.slug');
  need(input.name.trim().length > 0 && input.name.length <= 200, 'workspaces.name');
  checkGroups(input.groups, 'workspaces.groups');
  if (input.quotas !== undefined) checkQuotas(input.quotas, 'workspaces.quotas', {});
  need(
    input.mode === 'stored' ? input.credentialId !== undefined : input.credentialId === undefined,
    'workspaces.credentialId',
  );
  return {
    sql: `INSERT INTO workspaces (${WORKSPACE_COLS.join(', ')}) VALUES (${WORKSPACE_COLS.map(() => '?').join(', ')})`,
    params: [
      wid,
      input.slug,
      input.name,
      input.mode,
      input.instanceId,
      input.credentialId ?? null,
      input.role,
      JSON.stringify(input.groups),
      bit(input.customerData),
      bit(input.accounting),
      input.locale ?? null,
      now,
      bit(input.writes ?? false),
      bit(input.writesExperimental ?? false),
      input.approvalPolicy ?? 'panel',
      quotaColumn(input.quotas),
    ],
  };
}

function grantInsert(gid: string, input: NewGrant, now: number): SqlStatement {
  checkGroups(input.groups, 'grants.groups');
  if (input.quotas !== undefined) checkQuotas(input.quotas, 'grants.quotas', { unlimited: true });
  if (input.shopIds !== undefined) checkShops(input.shopIds, 'grants.shopIds');
  return {
    sql: `INSERT INTO grants (${GRANT_COLS.join(', ')}) VALUES (${GRANT_COLS.map(() => '?').join(', ')})`,
    params: [
      gid,
      input.workspaceId,
      input.userId,
      JSON.stringify(input.groups),
      bit(input.customerData),
      bit(input.accounting),
      input.shopIds === undefined ? null : JSON.stringify(input.shopIds),
      now,
      input.credentialId ?? null,
      bit(input.writes ?? false),
      quotaColumn(input.quotas),
    ],
  };
}

function workspaceSets(patch: Parameters<Storage['workspaces']['update']>[1]): Sets {
  const sets: Sets = [];
  if (patch.name !== undefined) {
    need(patch.name.trim().length > 0 && patch.name.length <= 200, 'workspaces.name');
    sets.push(['name', patch.name]);
  }
  if (patch.groups !== undefined) {
    checkGroups(patch.groups, 'workspaces.groups');
    sets.push(['"groups"', JSON.stringify(patch.groups)]);
  }
  if (patch.customerData !== undefined) sets.push(['customer_data', bit(patch.customerData)]);
  if (patch.accounting !== undefined) sets.push(['accounting', bit(patch.accounting)]);
  if (patch.locale !== undefined) sets.push(['locale', patch.locale]);
  if (patch.writes !== undefined) sets.push(['writes', bit(patch.writes)]);
  if (patch.writesExperimental !== undefined)
    sets.push(['writes_experimental', bit(patch.writesExperimental)]);
  if (patch.approvalPolicy !== undefined) {
    need(patch.approvalPolicy === 'panel' || patch.approvalPolicy === 'client', 'workspaces.approvalPolicy');
    sets.push(['approval_policy', patch.approvalPolicy]);
  }
  if (patch.quotas !== undefined) {
    checkQuotas(patch.quotas, 'workspaces.quotas', { removal: true });
    sets.push(['quotas', JSON.stringify(patch.quotas)]);
  }
  return sets;
}

function grantSets(patch: Parameters<Storage['grants']['update']>[1]): Sets {
  const sets: Sets = [];
  if (patch.groups !== undefined) {
    checkGroups(patch.groups, 'grants.groups');
    sets.push(['"groups"', JSON.stringify(patch.groups)]);
  }
  if (patch.customerData !== undefined) sets.push(['customer_data', bit(patch.customerData)]);
  if (patch.accounting !== undefined) sets.push(['accounting', bit(patch.accounting)]);
  if (patch.writes !== undefined) sets.push(['writes', bit(patch.writes)]);
  if (patch.quotas !== undefined) {
    checkQuotas(patch.quotas, 'grants.quotas', { unlimited: true, removal: true });
    sets.push(['quotas', JSON.stringify(patch.quotas)]);
  }
  if (patch.shopIds !== undefined) {
    if (patch.shopIds !== null) checkShops(patch.shopIds, 'grants.shopIds');
    sets.push(['shop_ids', patch.shopIds === null ? null : JSON.stringify(patch.shopIds)]);
  }
  return sets;
}

export function createSqlStorage(base: SqlDriver, options: SqlStorageOptions = {}): Storage {
  const driver = options.onAudit === undefined ? base : watchAudit(base, options.onAudit);
  const random = options.random ?? secureRandom;
  const id = (prefix: string): string => newId(prefix, random);

  /** One atomic batch; the audit row (when asked for) goes first and counts nothing in the result. */
  async function write(
    statements: readonly SqlStatement[],
    o: { audit?: NewAuditRecord | undefined; guard?: Guard | undefined; fk?: 'create' | 'delete' } = {},
  ): Promise<ReadonlyArray<{ readonly changes: number }>> {
    const all = o.audit ? [auditStatement(o.audit, o.guard), ...statements] : [...statements];
    try {
      const res = await driver.batch(all);
      return o.audit ? res.slice(1) : res;
    } catch (e) {
      throw mapDbError(e, o.fk);
    }
  }
  const forCreate = (
    opts: MutationOptions | undefined,
    targetId: string,
    workspaceId?: string,
  ): NewAuditRecord | undefined =>
    opts?.audit
      ? {
          ...opts.audit,
          targetId: opts.audit.targetId ?? targetId,
          ...(workspaceId === undefined ? {} : { workspaceId: opts.audit.workspaceId ?? workspaceId }),
        }
      : undefined;
  const and = (a: Guard | undefined, b: Guard | undefined): Guard | undefined =>
    a && b ? { sql: `(${a.sql}) AND (${b.sql})`, params: [...a.params, ...b.params] } : (a ?? b);
  /** The stored sealed value of credential `cid` is `expect` (compared by its parts, not by JSON text). */
  const sealedIs = (cid: string, expect: SealedSecret): Guard => ({
    sql: `EXISTS (SELECT 1 FROM credentials WHERE id = ? AND kv = ? AND json_extract(sealed, '$.dk') = ? AND json_extract(sealed, '$.iv') = ? AND json_extract(sealed, '$.ct') = ?)`,
    params: [cid, expect.kv, expect.dk, expect.iv, expect.ct],
  });
  /** Holds unless `uid` is an enabled owner and no other enabled owner exists. */
  const otherOwnerRemains = (uid: string): Guard => ({
    sql: `(NOT EXISTS (SELECT 1 FROM users WHERE id = ? AND role = 'owner' AND disabled_at IS NULL) OR EXISTS (SELECT 1 FROM users WHERE id <> ? AND role = 'owner' AND disabled_at IS NULL))`,
    params: [uid, uid],
  });
  const exists = (table: string, rowId: string): Guard => ({
    sql: `EXISTS (SELECT 1 FROM ${table} WHERE id = ?)`,
    params: [rowId],
  });

  async function one<T>(
    sql: string,
    params: readonly SqlValue[],
    map: (r: SqlRow) => T,
  ): Promise<T | undefined> {
    const rows = await driver.all({ sql, params });
    const row = rows[0];
    return row ? map(row) : undefined;
  }
  async function getById<T>(
    table: string,
    cols: readonly string[],
    rowId: string,
    map: (r: SqlRow) => T,
  ): Promise<T | undefined> {
    return one(`SELECT ${selectCols(cols)} FROM ${table} WHERE id = ?`, [rowId], map);
  }

  /** Keyset page over `(created_at, id)` ascending. */
  async function listPage<T>(o: {
    table: string;
    cols: readonly string[];
    tag: string;
    where?: readonly string[];
    params?: readonly SqlValue[];
    page: PageRequest | undefined;
    map: (r: SqlRow) => T;
  }): Promise<Page<T>> {
    const limit = pageLimit(o.page);
    const where = [...(o.where ?? [])];
    const params: SqlValue[] = [...(o.params ?? [])];
    if (o.page?.after !== undefined) {
      const [at, rowId] = decodeCursor(o.tag, o.page.after, 'ns') as [number, string];
      where.push('(created_at > ? OR (created_at = ? AND id > ?))');
      params.push(at, at, rowId);
    }
    const rows = await driver.all({
      sql: `SELECT ${selectCols(o.cols)} FROM ${o.table}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at ASC, id ASC LIMIT ?`,
      params: [...params, limit + 1],
    });
    const slice = rows.slice(0, limit);
    const last = slice[slice.length - 1];
    const more = rows.length > limit && last !== undefined;
    return {
      items: slice.map(o.map),
      ...(more ? { next: encodeCursor(o.tag, [Number(last['created_at']), String(last['id'])]) } : {}),
    };
  }

  function patchSql(
    table: string,
    rowId: string,
    sets: Array<[string, SqlValue]>,
    guard?: Guard,
  ): { sql: string; params: SqlValue[] } {
    const extra = guard ? ` AND ${guard.sql}` : '';
    const more = guard ? [...guard.params] : [];
    if (sets.length === 0)
      return { sql: `UPDATE ${table} SET id = id WHERE id = ?${extra}`, params: [rowId, ...more] };
    return {
      sql: `UPDATE ${table} SET ${sets.map(([c]) => `${c} = ${c === 'quotas' ? QUOTA_MERGE : '?'}`).join(', ')} WHERE id = ?${extra}`,
      params: [...sets.map(([, v]) => v), rowId, ...more],
    };
  }

  // -------------------------------------------------------------------------------------------------------------
  const users: Storage['users'] = {
    async create(input, now, opts) {
      const email = input.email.trim().toLowerCase();
      need(input.name.trim().length > 0 && input.name.length <= 200, 'users.name');
      need(email.length > 3 && email.length <= 254 && email.includes('@'), 'users.email');
      const uid = id('usr');
      await write(
        [
          {
            sql: 'INSERT INTO users (id, name, email, role, created_at) VALUES (?, ?, ?, ?, ?)',
            params: [uid, input.name, email, input.role, now],
          },
        ],
        { audit: forCreate(opts, uid) },
      );
      return (await users.get(uid)) as UserRecord;
    },
    get: (uid) => getById('users', USER_COLS, uid, mapUser),
    byEmail: (email) =>
      one(
        `SELECT ${selectCols(USER_COLS)} FROM users WHERE email = ?`,
        [email.trim().toLowerCase()],
        mapUser,
      ),
    list: (page) => listPage({ table: 'users', cols: USER_COLS, tag: 'usr', page, map: mapUser }),
    async getMany(ids) {
      const wanted = [...new Set(ids)].slice(0, 100);
      if (wanted.length === 0) return [];
      const rows = await driver.all({
        sql: `SELECT ${selectCols(USER_COLS)} FROM users WHERE id IN (${wanted.map(() => '?').join(', ')})`,
        params: wanted,
      });
      return rows.map(mapUser);
    },
    async find(q) {
      const where: string[] = [];
      const params: SqlValue[] = [];
      if (q?.role !== undefined) {
        where.push('role = ?');
        params.push(q.role);
      }
      if (q?.disabled !== undefined)
        where.push(q.disabled ? 'disabled_at IS NOT NULL' : 'disabled_at IS NULL');
      if (q?.emailPrefix === undefined)
        return listPage({
          table: 'users',
          cols: USER_COLS,
          tag: 'usr',
          where,
          params,
          page: q,
          map: mapUser,
        });
      const prefix = q.emailPrefix.toLowerCase();
      need(/^[\x21-\x7e]{1,64}$/.test(prefix), 'users.emailPrefix');
      // The range [prefix, prefix with its last character raised by one) is exactly the emails starting with it.
      const upper = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
      const limit = pageLimit(q);
      where.push('email >= ?', 'email < ?');
      params.push(prefix, upper);
      if (q.after !== undefined) {
        const [email] = decodeCursor('usm', q.after, 's') as [string];
        where.push('email > ?');
        params.push(email);
      }
      const rows = await driver.all({
        sql: `SELECT ${selectCols(USER_COLS)} FROM users WHERE ${where.join(' AND ')} ORDER BY email ASC LIMIT ?`,
        params: [...params, limit + 1],
      });
      const slice = rows.slice(0, limit);
      const last = slice[slice.length - 1];
      return {
        items: slice.map(mapUser),
        ...(rows.length > limit && last !== undefined
          ? { next: encodeCursor('usm', [String(last['email'])]) }
          : {}),
      };
    },
    async update(uid, patch, opts) {
      const current = (await users.get(uid)) ?? notFound('user');
      const sets: Array<[string, SqlValue]> = [];
      if (patch.name !== undefined) {
        need(patch.name.trim().length > 0 && patch.name.length <= 200, 'users.name');
        sets.push(['name', patch.name]);
      }
      if (patch.role !== undefined) sets.push(['role', patch.role]);
      if (patch.disabledAt !== undefined) sets.push(['disabled_at', patch.disabledAt]);
      const losesOwner =
        opts?.keepOneOwner === true &&
        ((patch.role !== undefined && patch.role !== 'owner') ||
          (patch.disabledAt !== undefined && patch.disabledAt !== null));
      const lastOwner = losesOwner ? otherOwnerRemains(uid) : undefined;
      const stmt = patchSql('users', uid, sets, lastOwner);
      // Disabling or demoting a person ends their sessions in the same batch (under the same last-owner guard).
      const endsSessions =
        (patch.disabledAt !== undefined && patch.disabledAt !== null) ||
        (patch.role !== undefined && RANK[patch.role] < RANK[current.role]);
      const statements: SqlStatement[] = [];
      // Demoted to member: the admin tokens go too, in the same batch (re-promotion must not revive them).
      if (patch.role === 'member' && current.role !== 'member')
        statements.push({
          sql: `UPDATE tokens SET revoked_at = ? WHERE user_id = ? AND kind = 'admin' AND revoked_at IS NULL${lastOwner ? ` AND ${lastOwner.sql}` : ''}`,
          params: [opts?.audit?.at ?? Date.now(), uid, ...(lastOwner?.params ?? [])],
        });
      if (endsSessions)
        statements.push({
          sql: `DELETE FROM sessions WHERE user_id = ?${lastOwner ? ` AND ${lastOwner.sql}` : ''}`,
          params: [uid, ...(lastOwner?.params ?? [])],
        });
      statements.push(stmt);
      const results = await write(statements, {
        audit: opts?.audit,
        guard: and(exists('users', uid), lastOwner),
      });
      const res = results[results.length - 1];
      if (!res?.changes) {
        if ((await users.get(uid)) === undefined) notFound('user');
        throw new StorageError('conflict', 'the last enabled owner cannot be demoted or disabled');
      }
      return (await users.get(uid)) ?? notFound('user');
    },
    async erase(uid, now, opts) {
      if ((await users.get(uid)) === undefined) notFound('user');
      // Every statement carries the same guard; none of them changes who is an enabled owner before the last one.
      const lastOwner = otherOwnerRemains(uid);
      const [, , , , , , , , erased] = await write(
        [
          {
            sql: `UPDATE tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND ${lastOwner.sql}`,
            params: [now, uid, ...lastOwner.params],
          },
          {
            sql: `DELETE FROM sessions WHERE user_id = ? AND ${lastOwner.sql}`,
            params: [uid, ...lastOwner.params],
          },
          {
            sql: `DELETE FROM identities WHERE user_id = ? AND ${lastOwner.sql}`,
            params: [uid, ...lastOwner.params],
          },
          {
            sql: `DELETE FROM grants WHERE user_id = ? AND ${lastOwner.sql}`,
            params: [uid, ...lastOwner.params],
          },
          // Their personal keys (ADR-0022): the grants that pointed at them are gone, so the secrets go with the person.
          {
            sql: `DELETE FROM credentials WHERE user_id = ? AND ${lastOwner.sql}`,
            params: [uid, ...lastOwner.params],
          },
          // Their proposed writes (ADR-0024). One being sent right now keeps its row, without the text, so that its
          // outcome is still recorded in the audit; the purge deletes it a day after it ends.
          {
            sql: `DELETE FROM pending_writes WHERE user_id = ? AND status <> 'executing' AND ${lastOwner.sql}`,
            params: [uid, ...lastOwner.params],
          },
          {
            sql: `UPDATE pending_writes SET ${CLEAR_TEXT} WHERE user_id = ? AND status = 'executing' AND ${lastOwner.sql}`,
            params: [uid, ...lastOwner.params],
          },
          // Their task records and sealed results (ADR-0030).
          {
            sql: `DELETE FROM tasks WHERE user_id = ? AND ${lastOwner.sql}`,
            params: [uid, ...lastOwner.params],
          },
          patchSql(
            'users',
            uid,
            [
              ['name', '(erased)'],
              ['email', `erased-${uid}@invalid`],
              ['disabled_at', now],
            ],
            lastOwner,
          ),
        ],
        { audit: opts?.audit, guard: and(exists('users', uid), lastOwner) },
      );
      if (!erased?.changes) {
        if ((await users.get(uid)) === undefined) notFound('user');
        throw new StorageError('conflict', 'the last enabled owner cannot be erased');
      }
      return (await users.get(uid)) ?? notFound('user');
    },
    async count(role) {
      const row = await one(
        `SELECT COUNT(*) AS n FROM users${role ? ' WHERE role = ?' : ''}`,
        role ? [role] : [],
        (r) => Number(r['n']),
      );
      return row ?? 0;
    },
  };

  // -------------------------------------------------------------------------------------------------------------
  const checkIdentity = (provider: string, subject: string, email: string): string => {
    need(PROVIDERS.has(provider), 'identities.provider');
    need(subject.length > 0 && subject.length <= 255, 'identities.subject');
    const lower = email.trim().toLowerCase();
    need(lower.length > 3 && lower.length <= 254 && lower.includes('@'), 'identities.email');
    return lower;
  };
  /** The identity `(provider, subject)` is free and the user has none. */
  const identityFree = (uid: string, provider: string, subject: string): Guard => ({
    sql: `NOT EXISTS (SELECT 1 FROM identities WHERE user_id = ?) AND NOT EXISTS (SELECT 1 FROM identities WHERE provider = ? AND subject = ?)`,
    params: [uid, provider, subject],
  });

  const identities: Storage['identities'] = {
    find: (provider, subject) =>
      one(
        `SELECT ${selectCols(IDENTITY_COLS)} FROM identities WHERE provider = ? AND subject = ?`,
        [provider, subject],
        mapIdentity,
      ),
    byUser: (uid) =>
      one(`SELECT ${selectCols(IDENTITY_COLS)} FROM identities WHERE user_id = ?`, [uid], mapIdentity),
    async list(uid) {
      const rows = await driver.all({
        sql: `SELECT ${selectCols(IDENTITY_COLS)} FROM identities WHERE user_id = ? ORDER BY created_at, id`,
        params: [uid],
      });
      return rows.map(mapIdentity);
    },
    async bind(input, now, opts) {
      const email = checkIdentity(input.provider, input.subject, input.email);
      const iid = id('idn');
      const values: SqlValue[] = [iid, input.userId, input.provider, input.subject, email, now];
      const guard = and(
        {
          sql: 'EXISTS (SELECT 1 FROM users WHERE id = ? AND disabled_at IS NULL)',
          params: [input.userId],
        },
        identityFree(input.userId, input.provider, input.subject),
      ) as Guard;
      const [res] = await write(
        [
          {
            sql: `INSERT INTO identities (id, user_id, provider, subject, email, created_at) SELECT ${values.map(() => '?').join(', ')} WHERE ${guard.sql}`,
            params: [...values, ...guard.params],
          },
        ],
        { audit: forCreate(opts, iid), guard, fk: 'create' },
      );
      if (!res?.changes) throw new StorageError('conflict', 'the identity cannot be bound');
      return (await getById('identities', IDENTITY_COLS, iid, mapIdentity)) as IdentityRecord;
    },
    async provision(input, now, opts) {
      const email = checkIdentity(input.provider, input.subject, input.email);
      need(input.name.trim().length > 0 && input.name.length <= 200, 'users.name');
      const uid = id('usr');
      const iid = id('idn');
      const free: Guard = {
        sql: `NOT EXISTS (SELECT 1 FROM users WHERE email = ?) AND NOT EXISTS (SELECT 1 FROM identities WHERE provider = ? AND subject = ?)`,
        params: [email, input.provider, input.subject],
      };
      const withUser: Guard = {
        sql: `EXISTS (SELECT 1 FROM users WHERE id = ?) AND NOT EXISTS (SELECT 1 FROM identities WHERE provider = ? AND subject = ?)`,
        params: [uid, input.provider, input.subject],
      };
      const userValues: SqlValue[] = [uid, input.name, email, 'member', now];
      const identityValues: SqlValue[] = [iid, uid, input.provider, input.subject, email, now];
      const row = (a: NewAuditRecord, target: string): NewAuditRecord => ({
        ...a,
        userId: a.userId ?? uid,
        targetId: a.targetId ?? target,
      });
      const statements: SqlStatement[] = [];
      if (opts?.audit) statements.push(auditStatement(row(opts.audit.user, uid), free));
      statements.push({
        sql: `INSERT INTO users (id, name, email, role, created_at) SELECT ${userValues.map(() => '?').join(', ')} WHERE ${free.sql}`,
        params: [...userValues, ...free.params],
      });
      const userStatement = statements.length - 1;
      if (opts?.audit) statements.push(auditStatement(row(opts.audit.bind, iid), withUser));
      statements.push({
        sql: `INSERT INTO identities (id, user_id, provider, subject, email, created_at) SELECT ${identityValues.map(() => '?').join(', ')} WHERE ${withUser.sql}`,
        params: [...identityValues, ...withUser.params],
      });
      let results: ReadonlyArray<{ readonly changes: number }>;
      try {
        results = await driver.batch(statements);
      } catch (e) {
        throw mapDbError(e, 'create');
      }
      if (!results[userStatement]?.changes)
        throw new StorageError('conflict', 'the email or the identity is already in use');
      return {
        user: (await users.get(uid)) as UserRecord,
        identity: (await getById('identities', IDENTITY_COLS, iid, mapIdentity)) as IdentityRecord,
      };
    },
    async unbind(uid, opts) {
      // Sessions first: they reference the identity.
      const res = await write(
        [
          { sql: 'DELETE FROM sessions WHERE user_id = ?', params: [uid] },
          { sql: 'DELETE FROM identities WHERE user_id = ?', params: [uid] },
        ],
        {
          audit: opts?.audit,
          guard: { sql: 'EXISTS (SELECT 1 FROM identities WHERE user_id = ?)', params: [uid] },
        },
      );
      return (res[1]?.changes ?? 0) > 0;
    },
    async touchSignIn(iid, now, email) {
      const lower = email.trim().toLowerCase();
      need(lower.length > 3 && lower.length <= 254 && lower.includes('@'), 'identities.email');
      await driver.run({
        sql: 'UPDATE identities SET last_sign_in_at = ?, email = ? WHERE id = ?',
        params: [now, lower, iid],
      });
    },
  };

  // -------------------------------------------------------------------------------------------------------------
  const SESSION_CAP = 20;
  const sessions: Storage['sessions'] = {
    async create(input, now, opts) {
      need(PROVIDERS.has(input.provider), 'sessions.provider');
      need(/^[0-9a-f]{64}$/.test(input.secretHash), 'sessions.secretHash');
      need(isInt(input.expiresAt) && isInt(input.authenticatedAt), 'sessions.times');
      const cap = opts?.maxPerUser ?? SESSION_CAP;
      need(isInt(cap) && cap > 0, 'sessions.maxPerUser');
      const sid = id('ses');
      const values: SqlValue[] = [
        sid,
        input.userId,
        input.identityId,
        input.provider,
        input.secretHash,
        now,
        input.authenticatedAt,
        now,
        input.expiresAt,
      ];
      const guard: Guard = {
        sql: 'EXISTS (SELECT 1 FROM users WHERE id = ? AND disabled_at IS NULL) AND EXISTS (SELECT 1 FROM identities WHERE id = ? AND user_id = ?)',
        params: [input.userId, input.identityId, input.userId],
      };
      const [inserted] = await write(
        [
          {
            sql: `INSERT INTO sessions (${SESSION_COLS.join(', ')}) SELECT ${values.map(() => '?').join(', ')} WHERE ${guard.sql}`,
            params: [...values, ...guard.params],
          },
          // The oldest beyond the cap go in the same batch; the new session always stays.
          {
            sql: `DELETE FROM sessions WHERE user_id = ? AND id <> ? AND id NOT IN (SELECT id FROM sessions WHERE user_id = ? AND id <> ? ORDER BY created_at DESC, id DESC LIMIT ?)`,
            params: [input.userId, sid, input.userId, sid, cap - 1],
          },
        ],
        { audit: forCreate(opts, sid), guard, fk: 'create' },
      );
      if (!inserted?.changes) return undefined;
      return getById('sessions', SESSION_COLS, sid, mapSession);
    },
    get: (sid) => getById('sessions', SESSION_COLS, sid, mapSession),
    async recentForUser(uid, limit = 50) {
      need(Number.isInteger(limit) && limit >= 1 && limit <= 100, 'sessions.limit');
      const rows = await driver.all({
        sql: `SELECT ${selectCols(SESSION_COLS)} FROM sessions WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
        params: [uid, limit],
      });
      return rows.map(mapSession);
    },
    async touch(sid, now) {
      try {
        await driver.run({
          sql: 'UPDATE sessions SET last_seen_at = ? WHERE id = ? AND last_seen_at <= ?',
          params: [now, sid, now - 60_000],
        });
      } catch {
        // best effort: never fails a request
      }
    },
    async delete(sid, opts) {
      const [res] = await write([{ sql: 'DELETE FROM sessions WHERE id = ?', params: [sid] }], {
        audit: opts?.audit,
        guard: exists('sessions', sid),
      });
      return (res?.changes ?? 0) > 0;
    },
    async deleteAll(opts) {
      const [res] = await write([{ sql: 'DELETE FROM sessions', params: [] }], { audit: opts?.audit });
      return res?.changes ?? 0;
    },
    async deleteForUser(uid, opts) {
      const [res] = await write([{ sql: 'DELETE FROM sessions WHERE user_id = ?', params: [uid] }], {
        audit: opts?.audit,
        guard: { sql: 'EXISTS (SELECT 1 FROM sessions WHERE user_id = ?)', params: [uid] },
      });
      return res?.changes ?? 0;
    },
    async countForUser(uid) {
      return (
        (await one('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', [uid], (r) => Number(r['n']))) ?? 0
      );
    },
    async listForUser(uid, page) {
      const limit = pageLimit(page);
      const where = ['user_id = ?'];
      const params: SqlValue[] = [uid];
      if (page?.after !== undefined) {
        const [at, sid] = decodeCursor('ses', page.after, 'ns') as [number, string];
        where.push('(created_at < ? OR (created_at = ? AND id < ?))');
        params.push(at, at, sid);
      }
      const rows = await driver.all({
        sql: `SELECT ${selectCols(SESSION_COLS)} FROM sessions WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`,
        params: [...params, limit + 1],
      });
      const slice = rows.slice(0, limit);
      const last = slice[slice.length - 1];
      const more = rows.length > limit && last !== undefined;
      return {
        items: slice.map(mapSession),
        ...(more ? { next: encodeCursor('ses', [Number(last['created_at']), String(last['id'])]) } : {}),
      };
    },
    async deleteOthersForUser(uid, keepId, opts) {
      const [res] = await write(
        [{ sql: 'DELETE FROM sessions WHERE user_id = ? AND id <> ?', params: [uid, keepId] }],
        {
          audit: opts?.audit,
          guard: {
            sql: 'EXISTS (SELECT 1 FROM sessions WHERE user_id = ? AND id <> ?)',
            params: [uid, keepId],
          },
        },
      );
      return res?.changes ?? 0;
    },
    async purge(now, idleBefore, max) {
      need(isInt(max) && max > 0, 'sessions.purge max');
      const res = await driver.run({
        sql: 'DELETE FROM sessions WHERE id IN (SELECT id FROM sessions WHERE expires_at <= ? OR last_seen_at < ? LIMIT ?)',
        params: [now, idleBefore, max],
      });
      return res.changes;
    },
  };

  // -------------------------------------------------------------------------------------------------------------
  const instances: Storage['instances'] = {
    async create(input, now, opts) {
      const iid = id('ins');
      await write([instanceInsert(iid, input, now)], { audit: forCreate(opts, iid) });
      return (await instances.get(iid)) as InstanceRecord;
    },
    get: (iid) => getById('instances', INSTANCE_COLS, iid, mapInstance),
    byName: (name) =>
      one(`SELECT ${selectCols(INSTANCE_COLS)} FROM instances WHERE name = ?`, [name], mapInstance),
    list: (page) => listPage({ table: 'instances', cols: INSTANCE_COLS, tag: 'ins', page, map: mapInstance }),
    async delete(iid, opts) {
      if ((await instances.get(iid)) === undefined) notFound('instance');
      const used = await one(
        'SELECT (SELECT COUNT(*) FROM credentials WHERE instance_id = ?) + (SELECT COUNT(*) FROM workspaces WHERE instance_id = ?) AS n',
        [iid, iid],
        (r) => Number(r['n']),
      );
      if (used) throw new StorageError('conflict', 'the instance is still used by a credential or workspace');
      await write([{ sql: 'DELETE FROM instances WHERE id = ?', params: [iid] }], {
        audit: opts?.audit,
        guard: exists('instances', iid),
        fk: 'delete',
      });
    },
  };

  /** Deletes every personal key that no grant points at (after grants were deleted in the same batch). */
  const orphanKeys = (): SqlStatement => ({
    sql: `DELETE FROM credentials WHERE user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM grants WHERE grants.credential_id = credentials.id)`,
  });

  // -------------------------------------------------------------------------------------------------------------
  const credentials: Storage['credentials'] = {
    async create(input, now, opts) {
      await write([credentialInsert(input, now)], { audit: forCreate(opts, input.id), fk: 'create' });
      return (await credentials.get(input.id)) as CredentialRecord;
    },
    get: (cid) => getById('credentials', CREDENTIAL_COLS, cid, mapCredential),
    list(page) {
      return listPage({
        table: 'credentials',
        cols: CREDENTIAL_COLS,
        tag: 'crd',
        where: page?.instanceId === undefined ? [] : ['instance_id = ?'],
        params: page?.instanceId === undefined ? [] : [page.instanceId],
        page,
        map: mapCredential,
      });
    },
    listShared(page) {
      // The shared credentials only (no owner). `credentials_user` answers `user_id IS NULL` directly, so the cost is
      // the number of shared credentials (admin-made, few), not of personal keys (one or more per person).
      return listPage({
        table: 'credentials INDEXED BY credentials_user',
        cols: CREDENTIAL_COLS,
        tag: 'crd',
        where: page?.instanceId === undefined ? ['user_id IS NULL'] : ['user_id IS NULL', 'instance_id = ?'],
        params: page?.instanceId === undefined ? [] : [page.instanceId],
        page,
        map: mapCredential,
      });
    },
    async updateSealed(cid, sealed, extra, opts) {
      need(isInt(sealed.kv), 'credentials.sealed');
      if ((await credentials.get(cid)) === undefined) notFound('credential');
      const sets: Array<[string, SqlValue]> = [
        ['sealed', JSON.stringify(sealed)],
        ['kv', sealed.kv],
      ];
      if (extra?.hint !== undefined) {
        need(extra.hint.length <= 16, 'credentials.hint');
        sets.push(['hint', extra.hint]);
      }
      if (extra?.validation !== undefined) sets.push(['validation', JSON.stringify(extra.validation)]);
      const expected = opts?.expect === undefined ? undefined : sealedIs(cid, opts.expect);
      const [res] = await write([patchSql('credentials', cid, sets, expected)], {
        audit: opts?.audit,
        guard: and(exists('credentials', cid), expected),
      });
      return (res?.changes ?? 0) > 0;
    },
    async setValidation(cid, validation, opts) {
      if ((await credentials.get(cid)) === undefined) notFound('credential');
      const expected = opts?.expect === undefined ? undefined : sealedIs(cid, opts.expect);
      const [res] = await write(
        [patchSql('credentials', cid, [['validation', JSON.stringify(validation)]], expected)],
        { audit: opts?.audit, guard: and(exists('credentials', cid), expected) },
      );
      return (res?.changes ?? 0) > 0;
    },
    listNotWrappedWith(kv, page) {
      return listPage({
        table: 'credentials',
        cols: CREDENTIAL_COLS,
        tag: 'crk',
        where: ['kv <> ?'],
        params: [kv],
        page,
        map: mapCredential,
      });
    },
    async countNotWrappedWith(kv) {
      const rows = await driver.all({
        sql: 'SELECT COUNT(*) AS n FROM credentials WHERE kv <> ?',
        params: [kv],
      });
      return Number(rows[0]?.['n'] ?? 0);
    },
    async delete(cid, opts) {
      if ((await credentials.get(cid)) === undefined) notFound('credential');
      const used = await one(
        'SELECT (SELECT COUNT(*) FROM workspaces WHERE credential_id = ?) + (SELECT COUNT(*) FROM grants WHERE credential_id = ?) AS n',
        [cid, cid],
        (r) => Number(r['n']),
      );
      if (used) throw new StorageError('conflict', 'the credential is still used by a workspace or grant');
      await write([{ sql: 'DELETE FROM credentials WHERE id = ?', params: [cid] }], {
        audit: opts?.audit,
        guard: exists('credentials', cid),
        fk: 'delete',
      });
    },
  };

  // -------------------------------------------------------------------------------------------------------------
  const workspaces: Storage['workspaces'] = {
    async create(input, now, opts) {
      const wid = id('wsp');
      const insert = workspaceInsert(wid, input, now);
      if (input.credentialId !== undefined) {
        const cred = await credentials.get(input.credentialId);
        if (!cred) notFound('credential');
        need(cred.instanceId === input.instanceId, 'workspaces.credentialId');
        // A person's own key is never a shared credential (ADR-0022).
        need(cred.userId === undefined, 'workspaces.credentialId');
      }
      await write([insert], { audit: forCreate(opts, wid, wid), fk: 'create' });
      return (await workspaces.get(wid)) as WorkspaceRecord;
    },
    get: (wid) => getById('workspaces', WORKSPACE_COLS, wid, mapWorkspace),
    bySlug: (slug) =>
      one(`SELECT ${selectCols(WORKSPACE_COLS)} FROM workspaces WHERE slug = ?`, [slug], mapWorkspace),
    list: (page) =>
      listPage({ table: 'workspaces', cols: WORKSPACE_COLS, tag: 'wsp', page, map: mapWorkspace }),
    async update(wid, patch, opts) {
      if ((await workspaces.get(wid)) === undefined) notFound('workspace');
      const sets = workspaceSets(patch);
      await write([patchSql('workspaces', wid, sets)], {
        audit: opts?.audit,
        guard: exists('workspaces', wid),
      });
      return (await workspaces.get(wid)) ?? notFound('workspace');
    },
    async delete(wid, now, opts) {
      if ((await workspaces.get(wid)) === undefined) notFound('workspace');
      await write(
        [
          {
            sql: `UPDATE tokens SET revoked_at = ? WHERE workspace_id = ? AND kind = 'device' AND revoked_at IS NULL`,
            params: [now, wid],
          },
          { sql: 'DELETE FROM grants WHERE workspace_id = ?', params: [wid] },
          { sql: 'DELETE FROM tasks WHERE workspace_id = ?', params: [wid] },
          { sql: 'DELETE FROM workspaces WHERE id = ?', params: [wid] },
          // The personal keys of the deleted grants (ADR-0022): the keys of this instance that nothing points at now.
          orphanKeys(),
        ],
        { audit: opts?.audit, guard: exists('workspaces', wid), fk: 'delete' },
      );
    },
  };

  // -------------------------------------------------------------------------------------------------------------
  const grants: Storage['grants'] = {
    async create(input, now, opts) {
      const gid = id('grt');
      await write([grantInsert(gid, input, now)], { audit: forCreate(opts, gid), fk: 'create' });
      return (await grants.get(gid)) as GrantRecord;
    },
    get: (gid) => getById('grants', GRANT_COLS, gid, mapGrant),
    list(page) {
      const where: string[] = [];
      const params: SqlValue[] = [];
      if (page?.workspaceId !== undefined) {
        where.push('workspace_id = ?');
        params.push(page.workspaceId);
      }
      if (page?.userId !== undefined) {
        where.push('user_id = ?');
        params.push(page.userId);
      }
      return listPage({ table: 'grants', cols: GRANT_COLS, tag: 'grt', where, params, page, map: mapGrant });
    },
    async update(gid, patch, opts) {
      if ((await grants.get(gid)) === undefined) notFound('grant');
      const sets = grantSets(patch);
      await write([patchSql('grants', gid, sets)], { audit: opts?.audit, guard: exists('grants', gid) });
      return (await grants.get(gid)) ?? notFound('grant');
    },
    async delete(gid, now, opts) {
      const current = await grants.get(gid);
      if (current === undefined) notFound('grant');
      await write(
        [
          {
            sql: `UPDATE tokens SET revoked_at = ? WHERE kind = 'device' AND revoked_at IS NULL
              AND workspace_id = (SELECT workspace_id FROM grants WHERE id = ?)
              AND user_id = (SELECT user_id FROM grants WHERE id = ?)`,
            params: [now, gid, gid],
          },
          { sql: 'DELETE FROM grants WHERE id = ?', params: [gid] },
          // The person's personal key for this workspace goes with the grant (ADR-0022).
          ...(current.credentialId === undefined
            ? []
            : [
                {
                  sql: `DELETE FROM credentials WHERE id = ? AND user_id = ? AND NOT EXISTS (SELECT 1 FROM grants WHERE credential_id = credentials.id)`,
                  params: [current.credentialId, current.userId],
                },
              ]),
        ],
        { audit: opts?.audit, guard: exists('grants', gid), fk: 'delete' },
      );
    },
  };

  // -------------------------------------------------------------------------------------------------------------
  const account: Storage['account'] = {
    async workspaces(uid, page) {
      const limit = pageLimit(page);
      const where = ['g.user_id = ?'];
      const params: SqlValue[] = [uid];
      if (page?.personalOnly === true) where.push(`w.mode = 'personal'`);
      if (page?.after !== undefined) {
        const [at, gid] = decodeCursor('acw', page.after, 'ns') as [number, string];
        where.push('(g.created_at > ? OR (g.created_at = ? AND g.id > ?))');
        params.push(at, at, gid);
      }
      const rows = await driver.all({
        sql: `SELECT ${[selectCols(GRANT_COLS, 'g', 'g_'), selectCols(WORKSPACE_COLS, 'w', 'w_'), selectCols(CREDENTIAL_COLS, 'c', 'c_')].join(', ')}
          FROM grants g
          JOIN workspaces w ON w.id = g.workspace_id
          LEFT JOIN credentials c ON c.id = g.credential_id AND c.user_id = g.user_id
          WHERE ${where.join(' AND ')} ORDER BY g.created_at ASC, g.id ASC LIMIT ?`,
        params: [...params, limit + 1],
      });
      const slice = rows.slice(0, limit);
      const last = slice[slice.length - 1];
      const more = rows.length > limit && last !== undefined;
      return {
        items: slice.map(
          (r): AccountWorkspace => ({
            grant: mapGrant(subRow(r, 'g_')),
            workspace: mapWorkspace(subRow(r, 'w_')),
            ...(r['c_id'] === null || r['c_id'] === undefined
              ? {}
              : { credential: mapCredential(subRow(r, 'c_')) }),
          }),
        ),
        ...(more ? { next: encodeCursor('acw', [Number(last['g_created_at']), String(last['g_id'])]) } : {}),
      };
    },
  };

  const personalKeys: Storage['personalKeys'] = {
    async set(input, now, opts) {
      const c = input.credential;
      need(ID.test(c.id), 'credentials.id');
      need(LABEL.test(c.name), 'credentials.name');
      need(c.hint.length <= 16, 'credentials.hint');
      need(isInt(c.sealed.kv), 'credentials.sealed');
      need(c.authKind !== 'oauth2', 'credentials.authKind');
      need(isInt(input.maxPerUser) && input.maxPerUser > 0, 'personalKeys.maxPerUser');
      const replaces = input.replaces ?? '';
      const guard: Guard = {
        sql: `EXISTS (SELECT 1 FROM grants g JOIN workspaces w ON w.id = g.workspace_id
            WHERE g.id = ? AND g.user_id = ? AND g.workspace_id = ? AND w.mode = 'personal' AND w.instance_id = ? AND w.role = ?
              AND COALESCE(g.credential_id, '') = ?)
          AND ((SELECT COUNT(*) FROM credentials WHERE user_id = ?) < ? OR ? <> '')`,
        params: [
          input.grantId,
          input.userId,
          input.workspaceId,
          input.instanceId,
          input.role,
          replaces,
          input.userId,
          input.maxPerUser,
          replaces,
        ],
      };
      const values: SqlValue[] = [
        c.id,
        input.instanceId,
        c.name,
        input.role,
        c.authKind,
        null,
        JSON.stringify(c.sealed),
        c.hint,
        null,
        c.validation ? JSON.stringify(c.validation) : null,
        now,
        input.userId,
        c.sealed.kv,
      ];
      const [inserted] = await write(
        [
          {
            sql: `INSERT INTO credentials (${CREDENTIAL_COLS.join(', ')}, kv) SELECT ${values.map(() => '?').join(', ')} WHERE ${guard.sql}`,
            params: [...values, ...guard.params],
          },
          {
            sql: `UPDATE grants SET credential_id = ? WHERE id = ? AND COALESCE(credential_id, '') = ? AND EXISTS (SELECT 1 FROM credentials WHERE id = ?)`,
            params: [c.id, input.grantId, replaces, c.id],
          },
          {
            sql: `DELETE FROM credentials WHERE id = ? AND user_id = ? AND NOT EXISTS (SELECT 1 FROM grants WHERE credential_id = credentials.id)`,
            params: [replaces, input.userId],
          },
        ],
        { audit: forCreate(opts, c.id, input.workspaceId), guard, fk: 'create' },
      );
      if (!inserted?.changes)
        throw new StorageError(
          'conflict',
          'the grant is not a personal grant of this person, changed meanwhile, or the person holds the most personal keys',
        );
      return (await credentials.get(c.id)) as CredentialRecord;
    },
    async remove(gid, uid, opts) {
      const g = await grants.get(gid);
      if (g === undefined || g.userId !== uid || g.credentialId === undefined) return false;
      const guard: Guard = {
        sql: `EXISTS (SELECT 1 FROM grants WHERE id = ? AND user_id = ? AND credential_id = ?)`,
        params: [gid, uid, g.credentialId],
      };
      const [unpointed] = await write(
        [
          {
            sql: `UPDATE grants SET credential_id = NULL WHERE id = ? AND user_id = ? AND credential_id = ?`,
            params: [gid, uid, g.credentialId],
          },
          {
            sql: `DELETE FROM credentials WHERE id = ? AND user_id = ? AND NOT EXISTS (SELECT 1 FROM grants WHERE credential_id = credentials.id)`,
            params: [g.credentialId, uid],
          },
        ],
        {
          audit: opts?.audit ? { ...opts.audit, targetId: opts.audit.targetId ?? g.credentialId } : undefined,
          guard,
          fk: 'delete',
        },
      );
      return (unpointed?.changes ?? 0) > 0;
    },
    async count(uid) {
      return (
        (await one('SELECT COUNT(*) AS n FROM credentials WHERE user_id = ?', [uid], (r) =>
          Number(r['n']),
        )) ?? 0
      );
    },
  };

  // -------------------------------------------------------------------------------------------------------------
  // A configuration import (ADR-0031): every change and every audit row in ONE batch.

  /**
   * A statement that does nothing while `holds` is true and otherwise breaks the NOT NULL of `settings.key`, which
   * rolls the whole batch back (there is no interactive transaction to read and decide in).
   */
  const mustHold = (holds: Guard): SqlStatement => ({
    sql: `INSERT INTO settings (key, value) SELECT NULL, '' WHERE NOT (${holds.sql})`,
    params: holds.params,
  });
  /** The row of `table` is still there with these values. `json()` compares JSON columns by content. */
  const stillIs = (
    table: string,
    rowId: string,
    values: ReadonlyArray<readonly [column: string, value: SqlValue, json?: 'json']>,
  ): Guard => ({
    sql: `EXISTS (SELECT 1 FROM ${table} WHERE id = ? AND ${values
      .map(([c, , json]) => (json ? `json(${c}) IS json(?)` : `${c} IS ?`))
      .join(' AND ')})`,
    params: [rowId, ...values.map(([, v]) => v)],
  });
  const json = (v: unknown): string | null => (v === undefined ? null : JSON.stringify(v));

  function expectations(e: ConfigChanges['expect']): SqlStatement[] {
    return [
      ...e.instances.map((i) =>
        mustHold(
          stillIs('instances', i.id, [
            ['name', i.name],
            ['api_base', i.apiBase],
            ['token_url', i.tokenUrl ?? null],
          ]),
        ),
      ),
      ...e.credentials.map((c) =>
        mustHold(
          and(
            stillIs('credentials', c.id, [
              ['instance_id', c.instanceId],
              ['name', c.name],
              ['role', c.role],
              ['auth_kind', c.authKind],
              ['client_id', c.clientId ?? null],
              ['shop_id', c.shopId ?? null],
              ['user_id', c.userId ?? null],
            ]),
            sealedIs(c.id, c.sealed),
          ) as Guard,
        ),
      ),
      ...e.workspaces.map((w) =>
        mustHold(
          stillIs('workspaces', w.id, [
            ['slug', w.slug],
            ['name', w.name],
            ['mode', w.mode],
            ['instance_id', w.instanceId],
            ['credential_id', w.credentialId ?? null],
            ['role', w.role],
            ['"groups"', json(w.groups), 'json'],
            ['customer_data', bit(w.customerData)],
            ['accounting', bit(w.accounting)],
            ['locale', w.locale ?? null],
            ['writes', bit(w.writes)],
            ['writes_experimental', bit(w.writesExperimental)],
            ['approval_policy', w.approvalPolicy],
            ['quotas', json(w.quotas), 'json'],
          ]),
        ),
      ),
      ...e.grants.map((g) =>
        mustHold(
          stillIs('grants', g.id, [
            ['workspace_id', g.workspaceId],
            ['user_id', g.userId],
            ['"groups"', json(g.groups), 'json'],
            ['customer_data', bit(g.customerData)],
            ['accounting', bit(g.accounting)],
            ['writes', bit(g.writes)],
            ['shop_ids', json(g.shopIds), 'json'],
            ['quotas', json(g.quotas), 'json'],
          ]),
        ),
      ),
      ...e.users.map((u) => mustHold(stillIs('users', u.id, [['email', u.email]]))),
    ];
  }

  const config: Storage['config'] = {
    async apply(c, now) {
      const listed = (records: ReadonlyArray<{ id: string }>, updates: ReadonlyArray<{ id: string }>) =>
        updates.every((u) => records.some((r) => r.id === u.id));
      need(
        listed(c.expect.credentials, c.secrets) &&
          listed(c.expect.workspaces, c.workspaceUpdates) &&
          listed(c.expect.grants, c.grantUpdates),
        'config.expect',
      );
      const statements: SqlStatement[] = [
        ...expectations(c.expect),
        ...c.audit.map((a) => auditStatement(a, undefined)),
        ...c.instances.map((i) => instanceInsert(i.id, i, now)),
        ...c.credentials.map((i) => credentialInsert(i, now)),
        ...c.workspaces.map((w) => workspaceInsert(w.id, w, now)),
        ...c.grants.map((g) => grantInsert(g.id, g, now)),
        ...c.secrets.map((u) => {
          need(isInt(u.sealed.kv) && u.hint.length <= 16, 'credentials.sealed');
          return {
            sql: 'UPDATE credentials SET sealed = ?, kv = ?, hint = ?, validation = NULL WHERE id = ? AND user_id IS NULL',
            params: [JSON.stringify(u.sealed), u.sealed.kv, u.hint, u.id],
          };
        }),
        ...c.workspaceUpdates.map((u) => patchSql('workspaces', u.id, workspaceSets(u.patch))),
        ...c.grantUpdates.map((u) => patchSql('grants', u.id, grantSets(u.patch))),
      ];
      try {
        if (statements.length > 0) await driver.batch(statements);
      } catch (e) {
        if (e instanceof Error && e.message.includes('NOT NULL constraint failed: settings.key'))
          throw new StorageError('conflict', 'a record changed or was removed since it was read');
        throw mapDbError(e, 'create');
      }
    },
  };

  // -------------------------------------------------------------------------------------------------------------
  const live = (now: number): { sql: string; params: SqlValue[] } => ({
    sql: 'revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)',
    params: [now],
  });

  const tokens: Storage['tokens'] = {
    async create(input, now, opts) {
      need(input.name.trim().length > 0 && input.name.length <= 100, 'tokens.name');
      need(/^[0-9a-f]{64}$/.test(input.hash), 'tokens.hash');
      need(
        input.kind === 'device' ? input.workspaceId !== undefined : input.workspaceId === undefined,
        'tokens.workspaceId',
      );
      if (input.workspaceId !== undefined && (await workspaces.get(input.workspaceId)) === undefined) {
        notFound('workspace');
      }
      const tid = id('tkn');
      const values: SqlValue[] = [
        tid,
        input.kind,
        input.userId,
        input.workspaceId ?? null,
        input.name,
        input.hash,
        now,
        input.expiresAt ?? null,
        bit(input.writes ?? false),
      ];
      const columns = 'id, kind, user_id, workspace_id, name, hash, created_at, expires_at, writes';
      let cap: Guard | undefined;
      let insert: SqlStatement;
      if (opts?.maxLive === undefined) {
        insert = {
          sql: `INSERT INTO tokens (${columns}) VALUES (${values.map(() => '?').join(', ')})`,
          params: values,
        };
      } else {
        need(isInt(opts.maxLive) && opts.maxLive > 0, 'tokens.maxLive');
        const l = live(now);
        cap = {
          sql: `(SELECT COUNT(*) FROM tokens WHERE user_id = ? AND kind = ? AND ${l.sql}) < ?`,
          params: [input.userId, input.kind, ...l.params, opts.maxLive],
        };
        insert = {
          sql: `INSERT INTO tokens (${columns}) SELECT ${values.map(() => '?').join(', ')} WHERE ${cap.sql}`,
          params: [...values, ...cap.params],
        };
      }
      const [res] = await write([insert], { audit: forCreate(opts, tid), guard: cap, fk: 'create' });
      if (!res?.changes)
        throw new StorageError('conflict', 'the user holds the most live tokens of this kind');
      return (await tokens.get(tid)) as TokenRecord;
    },
    get: (tid) => getById('tokens', TOKEN_COLS, tid, mapToken),
    byHash: (hash) => one(`SELECT ${selectCols(TOKEN_COLS)} FROM tokens WHERE hash = ?`, [hash], mapToken),
    list(page) {
      const where: string[] = [];
      const params: SqlValue[] = [];
      if (page?.userId !== undefined) {
        where.push('user_id = ?');
        params.push(page.userId);
      }
      if (page?.workspaceId !== undefined) {
        where.push('workspace_id = ?');
        params.push(page.workspaceId);
      }
      if (page?.kind !== undefined) {
        where.push('kind = ?');
        params.push(page.kind);
      }
      return listPage({ table: 'tokens', cols: TOKEN_COLS, tag: 'tkn', where, params, page, map: mapToken });
    },
    async countLive(userId: string, kind: TokenKind, now: number) {
      const l = live(now);
      const n = await one(
        `SELECT COUNT(*) AS n FROM tokens WHERE user_id = ? AND kind = ? AND ${l.sql}`,
        [userId, kind, ...l.params],
        (r) => Number(r['n']),
      );
      return n ?? 0;
    },
    async revoke(tid, now, opts) {
      if ((await tokens.get(tid)) === undefined) notFound('token');
      await write(
        [{ sql: 'UPDATE tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?', params: [now, tid] }],
        { audit: opts?.audit, guard: exists('tokens', tid) },
      );
    },
    async purgeDead(before, max) {
      need(isInt(max) && max > 0, 'tokens.purgeDead max');
      // OAuth codes and tokens reference their device: they go first, in the same batch, for the same devices. The
      // last statement also skips a device that still has one (it goes in a later pass), so a foreign key never fails.
      const dead = `SELECT id FROM tokens WHERE ((revoked_at IS NOT NULL AND revoked_at < ?) OR (expires_at IS NOT NULL AND expires_at < ?))`;
      const params = [before, before];
      const res = await driver.batch([
        {
          sql: `DELETE FROM oauth_codes WHERE device_id IN (${dead} ORDER BY id LIMIT ?)`,
          params: [...params, max],
        },
        {
          sql: `DELETE FROM oauth_tokens WHERE device_id IN (${dead} ORDER BY id LIMIT ?)`,
          params: [...params, max],
        },
        {
          sql: `DELETE FROM tokens WHERE id IN (${dead} ORDER BY id LIMIT ?)
                AND NOT EXISTS (SELECT 1 FROM oauth_codes WHERE device_id = tokens.id)
                AND NOT EXISTS (SELECT 1 FROM oauth_tokens WHERE device_id = tokens.id)`,
          params: [...params, max],
        },
      ]);
      return res[2]?.changes ?? 0;
    },
    async touch(tid, now) {
      try {
        await driver.run({
          sql: 'UPDATE tokens SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)',
          params: [now, tid, now],
        });
      } catch {
        // best effort: never fails a request
      }
    },
  };

  // -------------------------------------------------------------------------------------------------------------
  const audit: Storage['audit'] = {
    async append(row) {
      const stmt = auditStatement(row, undefined);
      let rows: SqlRow[];
      try {
        rows = await driver.all({ ...stmt, sql: `${stmt.sql} RETURNING seq` });
      } catch (e) {
        throw mapDbError(e, undefined);
      }
      const seq = Number(rows[0]?.['seq']);
      if (!Number.isSafeInteger(seq)) throw new Error('storage: audit insert returned no seq');
      return { seq, ...row };
    },
    async list(page) {
      const limit = pageLimit(page);
      const where: string[] = [];
      const params: SqlValue[] = [];
      if (page?.workspaceId !== undefined) {
        where.push('workspace_id = ?');
        params.push(page.workspaceId);
      }
      if (page?.userId !== undefined) {
        where.push('user_id = ?');
        params.push(page.userId);
      }
      if (page?.since !== undefined) {
        where.push('at >= ?');
        params.push(page.since);
      }
      if (page?.after !== undefined) {
        const [seq] = decodeCursor('aud', page.after, 'n') as [number];
        where.push('seq < ?');
        params.push(seq);
      }
      const rows = await driver.all({
        sql: `SELECT ${selectCols(AUDIT_COLS)} FROM audit${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY seq DESC LIMIT ?`,
        params: [...params, limit + 1],
      });
      const slice = rows.slice(0, limit);
      const last = slice[slice.length - 1];
      const items: AuditRecord[] = slice.map(mapAudit);
      return {
        items,
        ...(rows.length > limit && last ? { next: encodeCursor('aud', [Number(last['seq'])]) } : {}),
      };
    },
    async purge(before, max) {
      need(isInt(max) && max > 0, 'audit.purge max');
      const res = await driver.run({
        sql: 'DELETE FROM audit WHERE seq IN (SELECT seq FROM audit WHERE at < ? ORDER BY seq LIMIT ?)',
        params: [before, max],
      });
      return res.changes;
    },

    /**
     * Cost bound (P4-05). Whatever the filters, one call examines at most `scanCap` entries of the `audit_at` index
     * inside the required time range (`INDEXED BY` pins the plan: the index already yields `(at, rowid)` order, so
     * there is never a sort of the whole range). Only the filters the indexes cannot serve with a time range (kind,
     * action, outcome, user, workspace, error code) make a row-by-row look-up necessary; they run over those
     * `scanCap` entries only. With such filters a first, index-only query finds where the scan window ends; the
     * second reads the rows of that window. A call that stops at the window's end hands back a cursor to continue
     * below it, so a rare filter costs many cheap calls, never one unbounded one. Rows read per call: at most
     * `scanCap` index entries + `scanCap` table rows (+ `limit` when there is no filter): 2000 by default, which on
     * D1's free plan (5 million rows read a day) is a few hundred page views, not a hazard.
     */
    async search(q) {
      need(isInt(q.from) && isInt(q.to) && q.from < q.to, 'audit.search range');
      const limit = q.limit ?? 50;
      need(isInt(limit) && limit >= 1 && limit <= 500, 'audit.search limit');
      const scanCap = q.scanCap ?? 2000;
      need(isInt(scanCap) && scanCap >= 100 && scanCap <= 20_000, 'audit.search scanCap');
      const base = ['at >= ?', 'at < ?'];
      const baseParams: SqlValue[] = [q.from, q.to];
      if (q.after !== undefined) {
        const [at, seq] = decodeCursor('audx', q.after, 'nn') as [number, number];
        base.push('(at < ? OR (at = ? AND seq < ?))');
        baseParams.push(at, at, seq);
      }
      const filters: string[] = [];
      const filterParams: SqlValue[] = [];
      const eq = (col: string, v: string | undefined, what: string) => {
        if (v === undefined) return;
        need(typeof v === 'string' && v.length > 0 && v.length <= 128, what);
        filters.push(`${col} = ?`);
        filterParams.push(v);
      };
      if (q.kind !== undefined)
        need(['tool', 'admin', 'auth', 'write'].includes(q.kind), 'audit.search kind');
      if (q.outcome !== undefined)
        need(['ok', 'error', 'refused', 'unknown'].includes(q.outcome), 'audit.search outcome');
      eq('kind', q.kind, 'audit.search kind');
      eq('action', q.action, 'audit.search action');
      eq('outcome', q.outcome, 'audit.search outcome');
      eq('user_id', q.userId, 'audit.search userId');
      eq('workspace_id', q.workspaceId, 'audit.search workspaceId');
      eq('error_code', q.errorCode, 'audit.search errorCode');

      let boundary: { at: number; seq: number } | undefined;
      const where = [...base];
      const params: SqlValue[] = [...baseParams];
      if (filters.length > 0) {
        const [edge] = await driver.all({
          sql: `SELECT at, seq FROM audit INDEXED BY audit_at WHERE ${base.join(' AND ')} ORDER BY at DESC, seq DESC LIMIT 1 OFFSET ?`,
          params: [...baseParams, scanCap - 1],
        });
        if (edge !== undefined) {
          boundary = { at: Number(edge['at']), seq: Number(edge['seq']) };
          where.push('(at > ? OR (at = ? AND seq >= ?))');
          params.push(boundary.at, boundary.at, boundary.seq);
        }
      }
      const rows = await driver.all({
        sql: `SELECT ${selectCols(AUDIT_COLS)} FROM audit INDEXED BY audit_at WHERE ${[...where, ...filters].join(' AND ')} ORDER BY at DESC, seq DESC LIMIT ?`,
        params: [...params, ...filterParams, limit + 1],
      });
      const cursorOf = (at: number, seq: number) => encodeCursor('audx', [at, seq]);
      if (rows.length > limit) {
        const last = rows[limit - 1] as SqlRow;
        return {
          items: rows.slice(0, limit).map(mapAudit),
          next: cursorOf(Number(last['at']), Number(last['seq'])),
          truncated: false,
        };
      }
      const items: AuditRecord[] = rows.map(mapAudit);
      return boundary === undefined
        ? { items, truncated: false }
        : { items, next: cursorOf(boundary.at, boundary.seq), truncated: true };
    },

    /**
     * One pass, one statement. The CTE takes the newest `scanCap` rows of the range from the `audit_at` index (any
     * kind, so a flood of authentication refusals cannot make it read more), materialised once; the five outer
     * selects (scanned, totals, per workspace, per tool, per user) aggregate that set in memory and return at most
     * `3 * top + 2` rows. Rows read: at most `scanCap` index entries plus as many table rows: 10,000 by default,
     * about 1 / 250 of D1's free daily allowance per view, and no CPU on the Worker beyond mapping a few dozen rows.
     */
    async usage(q) {
      need(isInt(q.from) && isInt(q.to) && q.from < q.to, 'audit.usage range');
      const top = q.top ?? 10;
      need(isInt(top) && top >= 1 && top <= 50, 'audit.usage top');
      const scanCap = q.scanCap ?? 10_000;
      need(isInt(scanCap) && scanCap >= 100 && scanCap <= 50_000, 'audit.usage scanCap');
      const aggregates = `count(*) AS calls, coalesce(sum(coalesce(r, 0)), 0) AS up, coalesce(sum(o = 'error'), 0) AS err, coalesce(sum(o = 'refused'), 0) AS ref, avg(d) AS avgd`;
      const group = (dim: string, col: string) =>
        `SELECT * FROM (SELECT '${dim}' AS dim, ${col} AS k, ${aggregates} FROM s WHERE kind = 'tool' GROUP BY ${col} ORDER BY calls DESC, up DESC, k LIMIT ?)`;
      const rows = await driver.all({
        sql: `WITH s AS MATERIALIZED (
          SELECT CASE WHEN action LIKE 'tasks.%' THEN 'task' ELSE kind END AS kind, workspace_id AS w, action AS a, user_id AS u, outcome AS o, upstream_requests AS r, duration_ms AS d
          FROM audit INDEXED BY audit_at WHERE at >= ? AND at < ? ORDER BY at DESC LIMIT ?)
          SELECT 'n' AS dim, NULL AS k, count(*) AS calls, 0 AS up, 0 AS err, 0 AS ref, NULL AS avgd FROM s
          UNION ALL SELECT 't', NULL, ${aggregates} FROM s WHERE kind = 'tool'
          UNION ALL ${group('w', 'w')}
          UNION ALL ${group('a', 'a')}
          UNION ALL ${group('u', 'u')}`,
        params: [q.from, q.to, scanCap, top, top, top],
      });
      const toGroup = (r: SqlRow): UsageGroup => {
        const avg = r['avgd'];
        return {
          key: r['k'] === null || r['k'] === undefined ? null : String(r['k']),
          calls: Number(r['calls']),
          upstreamRequests: Number(r['up']),
          errors: Number(r['err']),
          refused: Number(r['ref']),
          ...(avg === null || avg === undefined ? {} : { avgDurationMs: Math.round(Number(avg)) }),
        };
      };
      const of = (dim: string) => rows.filter((r) => r['dim'] === dim).map(toGroup);
      const { key: _key, ...totals } = of('t')[0] ?? toGroup({ calls: 0, up: 0, err: 0, ref: 0 });
      const scanned = of('n')[0]?.calls ?? 0;
      return {
        totals,
        byWorkspace: of('w'),
        byTool: of('a'),
        byUser: of('u'),
        scanned,
        capped: scanned >= scanCap,
      };
    },
  };

  // -------------------------------------------------------------------------------------------------------------
  const directory: Storage['directory'] = {
    async names(ids) {
      const lookup = async (table: 'users' | 'workspaces', wanted: readonly string[] | undefined) => {
        const out = new Map<string, string>();
        const unique = [...new Set(wanted ?? [])].filter((id) => typeof id === 'string' && ID.test(id));
        need(unique.length <= 200, 'directory.names ids');
        for (let i = 0; i < unique.length; i += 90) {
          const chunk = unique.slice(i, i + 90);
          const rows = await driver.all({
            sql: `SELECT id, name FROM ${table} WHERE id IN (${chunk.map(() => '?').join(', ')})`,
            params: chunk,
          });
          for (const r of rows) out.set(String(r['id']), String(r['name']));
        }
        return out;
      };
      const [users, workspaces] = await Promise.all([
        lookup('users', ids.users),
        lookup('workspaces', ids.workspaces),
      ]);
      return { users, workspaces };
    },
  };

  // -------------------------------------------------------------------------------------------------------------
  async function currentVersion(): Promise<number> {
    await driver.run({ sql: MIGRATIONS_TABLE });
    return (
      (await one('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations', [], (r) =>
        Number(r['v']),
      )) ?? 0
    );
  }

  return {
    async migrate() {
      const from = await currentVersion();
      const newest = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;
      if (from > newest) invalid('the database schema is newer than this server understands');
      let at = from;
      for (const m of MIGRATIONS) {
        if (m.version <= from) continue;
        try {
          await driver.batch(migrationBatch(m, Date.now()));
        } catch (e) {
          // Another process may have applied this step first.
          if ((await currentVersion()) >= m.version) {
            at = m.version;
            continue;
          }
          throw e;
        }
        at = m.version;
      }
      return { from, to: at };
    },
    schemaVersion: currentVersion,
    users,
    identities,
    sessions,
    instances,
    credentials,
    workspaces,
    grants,
    config,
    tokens,
    audit,
    directory,
    async access(tokenHash, workspaceSlug, now): Promise<AccessRow | undefined> {
      return one(
        `SELECT ${ACCESS_SELECT}
         FROM tokens t
         JOIN users u ON u.id = t.user_id
         JOIN workspaces w ON w.slug = ? AND w.id = t.workspace_id
         JOIN grants g ON g.workspace_id = w.id AND g.user_id = u.id
         JOIN instances i ON i.id = w.instance_id
         LEFT JOIN credentials c ON c.id = (CASE WHEN w.mode = 'personal' THEN g.credential_id ELSE w.credential_id END)
           AND (
             (w.mode = 'personal' AND c.user_id = u.id AND c.instance_id = w.instance_id AND c.role = w.role)
             OR (w.mode <> 'personal' AND c.user_id IS NULL)
           )
         WHERE t.hash = ? AND t.kind = 'device' AND t.revoked_at IS NULL
           AND (t.expires_at IS NULL OR t.expires_at > ?) AND u.disabled_at IS NULL`,
        [workspaceSlug, tokenHash, now],
        mapAccess,
      );
    },
    account,
    personalKeys,
    oauth: createOAuthStore({ driver, id, write, one }),
    pendingWrites: createPendingWriteStore({ driver, write, auditStatement, mapDbError }),
    limits: createLimitStore(driver, id, (now, max) => [
      quotaPurgeStatement(now, max),
      taskPurgeStatement(now, max),
    ]),
    tasks: createTaskRecords(driver, (a) => auditStatement(a, { sql: 'changes() > 0', params: [] })),
    quotas: createQuotaStore(driver, (a) => auditStatement(a, undefined)),
    settings: {
      async get(key) {
        return one('SELECT value FROM settings WHERE key = ?', [key], (r) => String(r['value']));
      },
      async set(key, value, opts) {
        need(key.length > 0 && key.length <= 128, 'settings.key');
        await write(
          [
            {
              sql: 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
              params: [key, value],
            },
          ],
          { audit: opts?.audit },
        );
      },
    },
    bootstrap: {
      async issue(hash, expiresAt) {
        need(/^[0-9a-f]{64}$/.test(hash), 'bootstrap.hash');
        need(isInt(expiresAt), 'bootstrap.expiresAt');
        await write([
          {
            sql: 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
            params: [BOOTSTRAP_KEY, JSON.stringify({ hash, expiresAt })],
          },
        ]);
      },
      async consume(hash, now, opts) {
        if (!/^[0-9a-f]{64}$/.test(hash)) return false;
        const guard: Guard = {
          sql: `EXISTS (SELECT 1 FROM settings WHERE key = ? AND json_extract(value, '$.hash') = ? AND json_extract(value, '$.expiresAt') > ?) AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'owner')`,
          params: [BOOTSTRAP_KEY, hash, now],
        };
        const [res] = await write(
          [
            {
              sql: `DELETE FROM settings WHERE key = ? AND json_extract(value, '$.hash') = ? AND json_extract(value, '$.expiresAt') > ? AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'owner')`,
              params: [BOOTSTRAP_KEY, hash, now],
            },
          ],
          { audit: opts?.audit, guard },
        );
        return (res?.changes ?? 0) > 0;
      },
      async claim(input, now) {
        need(/^[0-9a-f]{64}$/.test(input.hash), 'bootstrap.hash');
        need(/^[0-9a-f]{64}$/.test(input.tokenHash), 'tokens.hash');
        const email = input.email.trim().toLowerCase();
        need(input.name.trim().length > 0 && input.name.length <= 200, 'users.name');
        need(email.length > 3 && email.length <= 254 && email.includes('@'), 'users.email');
        const uid = id('usr');
        const tid = id('tkn');
        const code: Guard = {
          sql: `EXISTS (SELECT 1 FROM settings WHERE key = ? AND json_extract(value, '$.hash') = ? AND json_extract(value, '$.expiresAt') > ?)`,
          params: [BOOTSTRAP_KEY, input.hash, now],
        };
        const first: Guard = {
          sql: `(${code.sql}) AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'owner')`,
          params: code.params,
        };
        const withUser: Guard = {
          sql: `(${code.sql}) AND EXISTS (SELECT 1 FROM users WHERE id = ?)`,
          params: [...code.params, uid],
        };
        const withToken: Guard = {
          sql: `(${code.sql}) AND EXISTS (SELECT 1 FROM tokens WHERE id = ?)`,
          params: [...code.params, tid],
        };
        const row = (action: string, extra: Partial<NewAuditRecord>): NewAuditRecord => ({
          at: now,
          kind: 'admin',
          action,
          outcome: 'ok',
          ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
          ...extra,
        });
        const userValues: SqlValue[] = [uid, input.name, email, 'owner', now];
        const tokenValues: SqlValue[] = [
          tid,
          'admin',
          uid,
          null,
          'bootstrap',
          input.tokenHash,
          now,
          input.tokenExpiresAt,
        ];
        let results: ReadonlyArray<{ readonly changes: number }>;
        try {
          results = await driver.batch([
            auditStatement(row('bootstrap.consume', {}), first),
            {
              sql: `INSERT INTO users (id, name, email, role, created_at) SELECT ${userValues.map(() => '?').join(', ')} WHERE ${first.sql}`,
              params: [...userValues, ...first.params],
            },
            auditStatement(row('owner.bootstrap', { targetId: uid }), withUser),
            {
              sql: `INSERT INTO tokens (id, kind, user_id, workspace_id, name, hash, created_at, expires_at) SELECT ${tokenValues.map(() => '?').join(', ')} WHERE ${withUser.sql}`,
              params: [...tokenValues, ...withUser.params],
            },
            auditStatement(row('token.create', { targetId: tid, userId: uid }), withToken),
            {
              sql: `DELETE FROM settings WHERE key = ? AND EXISTS (SELECT 1 FROM tokens WHERE id = ?)`,
              params: [BOOTSTRAP_KEY, tid],
            },
          ]);
        } catch (e) {
          throw mapDbError(e, 'create');
        }
        if (!results[1]?.changes) return undefined;
        return { user: (await users.get(uid)) as UserRecord, token: (await tokens.get(tid)) as TokenRecord };
      },
      async claimWithIdentity(input, now) {
        need(/^[0-9a-f]{64}$/.test(input.hash), 'bootstrap.hash');
        const email = checkIdentity(input.provider, input.subject, input.email);
        need(input.name.trim().length > 0 && input.name.length <= 200, 'users.name');
        const uid = id('usr');
        const iid = id('idn');
        const code: Guard = {
          sql: `EXISTS (SELECT 1 FROM settings WHERE key = ? AND json_extract(value, '$.hash') = ? AND json_extract(value, '$.expiresAt') > ?)`,
          params: [BOOTSTRAP_KEY, input.hash, now],
        };
        const first: Guard = {
          sql: `(${code.sql}) AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'owner')`,
          params: code.params,
        };
        const withUser: Guard = {
          sql: `(${code.sql}) AND EXISTS (SELECT 1 FROM users WHERE id = ?) AND NOT EXISTS (SELECT 1 FROM identities WHERE provider = ? AND subject = ?)`,
          params: [...code.params, uid, input.provider, input.subject],
        };
        const row = (action: string, extra: Partial<NewAuditRecord>): NewAuditRecord => ({
          at: now,
          kind: 'auth',
          action,
          outcome: 'ok',
          userId: uid,
          ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
          ...extra,
        });
        const userValues: SqlValue[] = [uid, input.name, email, 'owner', now];
        const identityValues: SqlValue[] = [iid, uid, input.provider, input.subject, email, now];
        let results: ReadonlyArray<{ readonly changes: number }>;
        try {
          results = await driver.batch([
            auditStatement(row('setup.redeem', { targetId: uid }), first),
            {
              sql: `INSERT INTO users (id, name, email, role, created_at) SELECT ${userValues.map(() => '?').join(', ')} WHERE ${first.sql}`,
              params: [...userValues, ...first.params],
            },
            auditStatement({ ...row('identity.bind', { targetId: iid }), kind: 'admin' }, withUser),
            {
              sql: `INSERT INTO identities (id, user_id, provider, subject, email, created_at) SELECT ${identityValues.map(() => '?').join(', ')} WHERE ${withUser.sql}`,
              params: [...identityValues, ...withUser.params],
            },
            {
              sql: `DELETE FROM settings WHERE key = ? AND EXISTS (SELECT 1 FROM identities WHERE id = ?)`,
              params: [BOOTSTRAP_KEY, iid],
            },
          ]);
        } catch (e) {
          throw mapDbError(e, 'create');
        }
        if (!results[1]?.changes) return undefined;
        return {
          user: (await users.get(uid)) as UserRecord,
          identity: (await getById('identities', IDENTITY_COLS, iid, mapIdentity)) as IdentityRecord,
        };
      },
      async purge(now) {
        const [res] = await write([
          {
            sql: `DELETE FROM settings WHERE key = ? AND (json_extract(value, '$.expiresAt') <= ? OR EXISTS (SELECT 1 FROM users WHERE role = 'owner'))`,
            params: [BOOTSTRAP_KEY, now],
          },
        ]);
        return (res?.changes ?? 0) > 0;
      },
    },
    close: () => driver.close(),
  };
}
