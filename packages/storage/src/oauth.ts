// SPDX-License-Identifier: Apache-2.0
// The OAuth store (ADR-0023). Every write that must not race is one batch whose guards are in the SQL itself (D1 has no
// interactive transactions): the guard is evaluated by the database in the same atomic step as the change, and the
// caller reads back afterwards to tell which outcome happened. Statements that read what an earlier statement of the
// same batch changes are ordered so the guard sees the state before the change (inserts before the "mark used" update).

import { decodeCursor, encodeCursor, pageLimit } from './cursor.ts';
import {
  ACCESS_SELECT,
  mapAccess,
  mapOAuthClient,
  mapOAuthCode,
  mapOAuthToken,
  mapToken,
  OAUTH_CLIENT_COLS,
  OAUTH_CODE_COLS,
  OAUTH_TOKEN_COLS,
  selectCols,
  subRow,
  TOKEN_COLS,
} from './rows.ts';
import {
  type NewAuditRecord,
  type OAuthClientRecord,
  type OAuthClientView,
  type OAuthStore,
  type OAuthTokenPair,
  type SqlDriver,
  type SqlRow,
  type SqlStatement,
  type SqlValue,
  StorageError,
  type TokenRecord,
} from './types.ts';

interface Guard {
  readonly sql: string;
  readonly params: readonly SqlValue[];
}

export interface OAuthDeps {
  readonly driver: SqlDriver;
  readonly id: (prefix: string) => string;
  readonly write: (
    statements: readonly SqlStatement[],
    o?: { audit?: NewAuditRecord | undefined; guard?: Guard | undefined; fk?: 'create' | 'delete' },
  ) => Promise<ReadonlyArray<{ readonly changes: number }>>;
  readonly one: <T>(
    sql: string,
    params: readonly SqlValue[],
    map: (r: SqlRow) => T,
  ) => Promise<T | undefined>;
}

const HEX64 = /^[0-9a-f]{64}$/;
const DEFAULT_MAX_DCR_CLIENTS = 500;
const TOUCH_INTERVAL_MS = 60_000;

const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n);
function need(cond: boolean, message: string): void {
  if (!cond) throw new StorageError('invalid', message);
}
const placeholders = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

/** The device row `t` is live at `now`. */
const deviceLive = (t: string): string =>
  `${t}.kind = 'device' AND ${t}.revoked_at IS NULL AND (${t}.expires_at IS NULL OR ${t}.expires_at > ?)`;

/** The person who owns device row `t` is enabled: a disabled person can neither redeem a code nor rotate a token. */
const personEnabled = (t: string): string =>
  `EXISTS (SELECT 1 FROM users pu WHERE pu.id = ${t}.user_id AND pu.disabled_at IS NULL)`;

export function createOAuthStore(deps: OAuthDeps): OAuthStore {
  const { driver, id, write, one } = deps;

  const getToken = (tid: string): Promise<TokenRecord | undefined> =>
    one(`SELECT ${selectCols(TOKEN_COLS)} FROM tokens WHERE id = ?`, [tid], mapToken);
  const getClient = (rowId: string): Promise<OAuthClientRecord | undefined> =>
    one(`SELECT ${selectCols(OAUTH_CLIENT_COLS)} FROM oauth_clients WHERE id = ?`, [rowId], mapOAuthClient);
  const byClientId = (clientId: string): Promise<OAuthClientRecord | undefined> =>
    one(
      `SELECT ${selectCols(OAUTH_CLIENT_COLS)} FROM oauth_clients WHERE client_id = ?`,
      [clientId],
      mapOAuthClient,
    );
  const getCode: OAuthStore['getCode'] = (codeHash) =>
    one(`SELECT ${selectCols(OAUTH_CODE_COLS)} FROM oauth_codes WHERE hash = ?`, [codeHash], mapOAuthCode);
  const getOAuthToken: OAuthStore['getToken'] = (hash) =>
    one(`SELECT ${selectCols(OAUTH_TOKEN_COLS)} FROM oauth_tokens WHERE hash = ?`, [hash], mapOAuthToken);

  function checkPair(pair: OAuthTokenPair): void {
    need(HEX64.test(pair.accessHash) && HEX64.test(pair.refreshHash), 'oauth.pair.hash');
    need(pair.accessHash !== pair.refreshHash, 'oauth.pair.hash');
    need(isInt(pair.accessExpiresAt) && isInt(pair.refreshExpiresAt), 'oauth.pair.expiresAt');
  }
  function checkRedirects(uris: readonly string[]): void {
    need(
      Array.isArray(uris) &&
        uris.length >= 1 &&
        uris.length <= 10 &&
        uris.every((u) => typeof u === 'string' && u.length > 0 && u.length <= 512),
      'oauth.redirectUris',
    );
  }

  const clients: OAuthStore['clients'] = {
    get: getClient,
    byClientId,
    async upsertCimd(input, now) {
      need(input.clientId.length > 0 && input.clientId.length <= 256, 'oauth.clientId');
      need(input.name === undefined || input.name.length <= 200, 'oauth.name');
      checkRedirects(input.redirectUris);
      await write([
        {
          sql: `INSERT INTO oauth_clients (id, client_id, kind, name, redirect_uris, auth_method, fetched_at, stale_at, created_at)
                VALUES (?, ?, 'cimd', ?, ?, 'none', ?, ?, ?)
                ON CONFLICT (client_id) DO UPDATE SET name = excluded.name, redirect_uris = excluded.redirect_uris,
                  auth_method = excluded.auth_method, fetched_at = excluded.fetched_at, stale_at = excluded.stale_at
                WHERE oauth_clients.kind = 'cimd'`,
          params: [
            id('ocl'),
            input.clientId,
            input.name ?? null,
            JSON.stringify(input.redirectUris),
            input.fetchedAt,
            input.staleAt,
            now,
          ],
        },
      ]);
      const row = await byClientId(input.clientId);
      if (!row) throw new StorageError('conflict', 'oauth_clients.client_id is already in use');
      return row;
    },
    async registerDcr(input, now, opts) {
      need(input.clientId.length > 0 && input.clientId.length <= 64, 'oauth.clientId');
      need(input.name === undefined || input.name.length <= 200, 'oauth.name');
      checkRedirects(input.redirectUris);
      need(
        (input.authMethod === 'none') === (input.secretHash === undefined) &&
          (input.secretHash === undefined || HEX64.test(input.secretHash)),
        'oauth.secretHash',
      );
      const max = opts?.maxClients ?? DEFAULT_MAX_DCR_CLIENTS;
      need(isInt(max) && max > 0, 'oauth.maxClients');
      const rowId = id('ocl');
      const cap: Guard = {
        sql: `(SELECT COUNT(*) FROM oauth_clients WHERE kind = 'dcr') < ?`,
        params: [max],
      };
      const values: SqlValue[] = [
        rowId,
        input.clientId,
        'dcr',
        input.name ?? null,
        JSON.stringify(input.redirectUris),
        input.authMethod,
        input.secretHash ?? null,
        now,
      ];
      const [res] = await write(
        [
          {
            sql: `INSERT INTO oauth_clients (id, client_id, kind, name, redirect_uris, auth_method, secret_hash, created_at) SELECT ${placeholders(values.length)} WHERE ${cap.sql}`,
            params: [...values, ...cap.params],
          },
        ],
        {
          audit: opts?.audit ? { ...opts.audit, targetId: opts.audit.targetId ?? rowId } : undefined,
          guard: cap,
          fk: 'create',
        },
      );
      if (!res?.changes) throw new StorageError('conflict', 'the most DCR clients are registered');
      return (await getClient(rowId)) as OAuthClientRecord;
    },
    async list(page, now = Date.now()) {
      const limit = pageLimit(page);
      const where: string[] = [];
      const params: SqlValue[] = [];
      if (page?.kind !== undefined) {
        where.push('c.kind = ?');
        params.push(page.kind);
      }
      if (page?.after !== undefined) {
        const [at, rowId] = decodeCursor('ocl', page.after, 'ns') as [number, string];
        where.push('(c.created_at < ? OR (c.created_at = ? AND c.id < ?))');
        params.push(at, at, rowId);
      }
      const rows = await driver.all({
        sql: `SELECT ${selectCols(OAUTH_CLIENT_COLS, 'c')},
                (SELECT COUNT(*) FROM tokens t WHERE t.oauth_client_id = c.id AND ${deviceLive('t')}) AS live_devices
              FROM oauth_clients c${where.length ? ` WHERE ${where.join(' AND ')}` : ''}
              ORDER BY c.created_at DESC, c.id DESC LIMIT ?`,
        params: [now, ...params, limit + 1],
      });
      // `now` is bound first: it appears in the select list before the WHERE parameters.
      const slice = rows.slice(0, limit);
      const last = slice[slice.length - 1];
      const items: OAuthClientView[] = slice.map((r) => ({
        ...mapOAuthClient(r),
        liveDevices: Number(r['live_devices']),
      }));
      return {
        items,
        ...(rows.length > limit && last
          ? { next: encodeCursor('ocl', [Number(last['created_at']), String(last['id'])]) }
          : {}),
      };
    },
    async disable(cid, now, opts) {
      const enabled: Guard = {
        sql: `EXISTS (SELECT 1 FROM oauth_clients WHERE id = ? AND disabled_at IS NULL)`,
        params: [cid],
      };
      const res = await write(
        [
          // Before the client is marked: the guard of this statement still sees it enabled.
          {
            sql: `UPDATE tokens SET revoked_at = ? WHERE oauth_client_id = ? AND kind = 'device' AND revoked_at IS NULL AND ${enabled.sql}`,
            params: [now, cid, ...enabled.params],
          },
          {
            sql: 'UPDATE oauth_clients SET disabled_at = ? WHERE id = ? AND disabled_at IS NULL',
            params: [now, cid],
          },
          // The sealed grace pairs of the revoked devices go with them.
          {
            sql: `UPDATE oauth_tokens SET grace_sealed = NULL WHERE grace_sealed IS NOT NULL AND client_row_id = ?
                  AND EXISTS (SELECT 1 FROM tokens t WHERE t.id = oauth_tokens.device_id AND t.revoked_at IS NOT NULL)`,
            params: [cid],
          },
        ],
        {
          audit: opts?.audit ? { ...opts.audit, targetId: opts.audit.targetId ?? cid } : undefined,
          guard: enabled,
        },
      );
      return (res[1]?.changes ?? 0) > 0;
    },
    async enable(cid, opts) {
      const disabled: Guard = {
        sql: `EXISTS (SELECT 1 FROM oauth_clients WHERE id = ? AND disabled_at IS NOT NULL)`,
        params: [cid],
      };
      const res = await write(
        [
          {
            sql: 'UPDATE oauth_clients SET disabled_at = NULL WHERE id = ? AND disabled_at IS NOT NULL',
            params: [cid],
          },
        ],
        {
          audit: opts?.audit ? { ...opts.audit, targetId: opts.audit.targetId ?? cid } : undefined,
          guard: disabled,
        },
      );
      return (res[0]?.changes ?? 0) > 0;
    },
    async touch(cid, now) {
      try {
        await driver.run({
          sql: 'UPDATE oauth_clients SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at <= ?)',
          params: [now, cid, now - TOUCH_INTERVAL_MS],
        });
      } catch {
        // best effort: never fails a request
      }
    },
  };

  return {
    clients,

    async consent(input, now, opts) {
      need(HEX64.test(input.deviceHash) && HEX64.test(input.code.hash), 'oauth.hash');
      need(input.deviceName.trim().length > 0 && input.deviceName.length <= 100, 'tokens.name');
      need(isInt(input.maxLiveDevices) && input.maxLiveDevices > 0, 'tokens.maxLive');
      need(isInt(input.deviceExpiresAt) && isInt(input.code.expiresAt), 'oauth.expiresAt');
      const did = id('tkn');
      const { userId, workspaceId, clientRowId } = input;
      // The guard of the whole batch. The cap counts the user's live devices except the ones this consent replaces, so
      // its value is the same before and after the revocation below.
      const allowed: Guard = {
        sql: `EXISTS (SELECT 1 FROM users WHERE id = ? AND disabled_at IS NULL)
          AND EXISTS (SELECT 1 FROM grants WHERE workspace_id = ? AND user_id = ?)
          AND EXISTS (SELECT 1 FROM oauth_clients WHERE id = ? AND disabled_at IS NULL)
          AND (SELECT COUNT(*) FROM tokens t WHERE t.user_id = ? AND ${deviceLive('t')}
               AND NOT (COALESCE(t.oauth_client_id, '') = ? AND t.workspace_id = ?)) < ?`,
        params: [
          userId,
          workspaceId,
          userId,
          clientRowId,
          userId,
          now,
          clientRowId,
          workspaceId,
          input.maxLiveDevices,
        ],
      };
      const deviceValues: SqlValue[] = [
        did,
        'device',
        userId,
        workspaceId,
        input.deviceName,
        input.deviceHash,
        now,
        input.deviceExpiresAt,
        clientRowId,
        input.writes === true ? 1 : 0,
      ];
      const [, , device, code] = await write(
        [
          // A consent is a use: a DCR client that was consented to is never purged as unused.
          {
            sql: `UPDATE oauth_clients SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?) AND ${allowed.sql}`,
            params: [now, clientRowId, now, ...allowed.params],
          },
          {
            sql: `UPDATE tokens SET revoked_at = ? WHERE user_id = ? AND kind = 'device' AND workspace_id = ? AND oauth_client_id = ?
                  AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) AND ${allowed.sql}`,
            params: [now, userId, workspaceId, clientRowId, now, ...allowed.params],
          },
          {
            sql: `INSERT INTO tokens (id, kind, user_id, workspace_id, name, hash, created_at, expires_at, oauth_client_id, writes) SELECT ${placeholders(deviceValues.length)} WHERE ${allowed.sql}`,
            params: [...deviceValues, ...allowed.params],
          },
          {
            sql: `INSERT INTO oauth_codes (hash, device_id, client_row_id, redirect_uri, resource, code_challenge, expires_at)
                  SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM tokens WHERE id = ?)`,
            params: [
              input.code.hash,
              did,
              clientRowId,
              input.code.redirectUri,
              input.code.resource,
              input.code.codeChallenge,
              input.code.expiresAt,
              did,
            ],
          },
          // The devices this consent replaced were revoked at `now`: their sealed grace pairs go too.
          {
            sql: `UPDATE oauth_tokens SET grace_sealed = NULL WHERE grace_sealed IS NOT NULL AND device_id IN
                  (SELECT id FROM tokens WHERE user_id = ? AND workspace_id = ? AND oauth_client_id = ? AND revoked_at = ?)`,
            params: [userId, workspaceId, clientRowId, now],
          },
        ],
        {
          audit: opts?.audit
            ? {
                ...opts.audit,
                targetId: opts.audit.targetId ?? did,
                workspaceId: opts.audit.workspaceId ?? workspaceId,
              }
            : undefined,
          guard: allowed,
          fk: 'create',
        },
      );
      if (!device?.changes || !code?.changes) {
        // Nothing was written. Decide which guard failed with a follow-up read (nothing here is a decision input).
        const ok = await one(
          `SELECT
             (SELECT COUNT(*) FROM users WHERE id = ? AND disabled_at IS NULL)
             + (SELECT COUNT(*) FROM grants WHERE workspace_id = ? AND user_id = ?)
             + (SELECT COUNT(*) FROM oauth_clients WHERE id = ? AND disabled_at IS NULL) AS n`,
          [userId, workspaceId, userId, clientRowId],
          (r) => Number(r['n']),
        );
        throw new StorageError('conflict', ok === 3 ? 'device-cap' : 'not-allowed');
      }
      return { device: (await getToken(did)) as TokenRecord };
    },

    async redeemCode(codeHash, clientRowId, pair, now, opts) {
      need(HEX64.test(codeHash), 'oauth.hash');
      checkPair(pair);
      const from = `FROM oauth_codes c JOIN tokens t ON t.id = c.device_id
        WHERE c.hash = ? AND c.client_row_id = ? AND c.used_at IS NULL AND c.expires_at > ? AND ${deviceLive('t')} AND ${personEnabled('t')}`;
      const fromParams: SqlValue[] = [codeHash, clientRowId, now, now];
      const guard: Guard = { sql: `EXISTS (SELECT 1 ${from})`, params: fromParams };
      const insert = (hash: string, kind: 'access' | 'refresh', expiresAt: number): SqlStatement => ({
        sql: `INSERT INTO oauth_tokens (hash, kind, device_id, client_row_id, created_at, expires_at)
              SELECT ?, ?, c.device_id, c.client_row_id, ?, MIN(?, COALESCE(t.expires_at, ?)) ${from}`,
        params: [hash, kind, now, expiresAt, expiresAt, ...fromParams],
      });
      const res = await write(
        [
          // A code that was already used: its device (and so the whole family) goes. A no-op for a fresh code.
          {
            sql: `UPDATE tokens SET revoked_at = ? WHERE revoked_at IS NULL AND id IN
                  (SELECT device_id FROM oauth_codes WHERE hash = ? AND client_row_id = ? AND used_at IS NOT NULL)`,
            params: [now, codeHash, clientRowId],
          },
          {
            sql: `UPDATE oauth_tokens SET grace_sealed = NULL WHERE grace_sealed IS NOT NULL AND device_id IN
                  (SELECT device_id FROM oauth_codes WHERE hash = ? AND client_row_id = ? AND used_at IS NOT NULL)
                  AND EXISTS (SELECT 1 FROM tokens t WHERE t.id = oauth_tokens.device_id AND t.revoked_at IS NOT NULL)`,
            params: [codeHash, clientRowId],
          },
          insert(pair.accessHash, 'access', pair.accessExpiresAt),
          insert(pair.refreshHash, 'refresh', pair.refreshExpiresAt),
          // Last: the inserts above evaluated their guard while the code was still unused.
          {
            sql: `UPDATE oauth_codes SET used_at = ? WHERE hash = ? AND client_row_id = ? AND used_at IS NULL AND expires_at > ?
                  AND EXISTS (SELECT 1 FROM tokens t WHERE t.id = oauth_codes.device_id AND ${deviceLive('t')} AND ${personEnabled('t')})`,
            params: [now, codeHash, clientRowId, now, now],
          },
        ],
        { audit: opts?.audit, guard, fk: 'create' },
      );
      const code = await getCode(codeHash);
      if (res[2]?.changes && code) {
        return { outcome: 'redeemed', code, device: (await getToken(code.deviceId)) as TokenRecord };
      }
      if (!code || code.clientRowId !== clientRowId) return { outcome: 'invalid' };
      if (code.usedAt !== undefined) return { outcome: 'reused', deviceId: code.deviceId };
      return { outcome: 'invalid' };
    },

    getCode,

    async rotate(refreshHash, clientRowId, pair, grace, now, opts) {
      need(HEX64.test(refreshHash), 'oauth.hash');
      checkPair(pair);
      need(typeof grace.sealed === 'string' && grace.sealed.length > 0 && isInt(grace.until), 'oauth.grace');
      const from = `FROM oauth_tokens r JOIN tokens t ON t.id = r.device_id
        WHERE r.hash = ? AND r.kind = 'refresh' AND r.client_row_id = ? AND r.rotated_at IS NULL AND r.expires_at > ? AND ${deviceLive('t')} AND ${personEnabled('t')}`;
      const fromParams: SqlValue[] = [refreshHash, clientRowId, now, now];
      const replayFrom = `FROM oauth_tokens r JOIN tokens t ON t.id = r.device_id
        WHERE r.hash = ? AND r.kind = 'refresh' AND r.client_row_id = ? AND r.rotated_at IS NOT NULL
          AND (r.grace_until IS NULL OR r.grace_until <= ?) AND ${deviceLive('t')}`;
      const replayParams: SqlValue[] = [refreshHash, clientRowId, now, now];
      const replay: Guard = { sql: `EXISTS (SELECT 1 ${replayFrom})`, params: replayParams };
      const insert = (hash: string, kind: 'access' | 'refresh', expiresAt: number): SqlStatement => ({
        sql: `INSERT INTO oauth_tokens (hash, kind, device_id, client_row_id, created_at, expires_at)
              SELECT ?, ?, r.device_id, r.client_row_id, ?, MIN(?, COALESCE(t.expires_at, ?)) ${from}`,
        params: [hash, kind, now, expiresAt, expiresAt, ...fromParams],
      });
      const res = await write(
        [
          {
            sql: `UPDATE tokens SET revoked_at = ? WHERE id IN (SELECT t.id ${replayFrom}) AND revoked_at IS NULL`,
            params: [now, ...replayParams],
          },
          // Sealed pairs of this device whose window is over, or of a device the line above just revoked, go now.
          // Inside a live window (`grace_until > now`, device live) a blob is never touched.
          {
            sql: `UPDATE oauth_tokens SET grace_sealed = NULL WHERE grace_sealed IS NOT NULL
                  AND device_id IN (SELECT device_id FROM oauth_tokens WHERE hash = ? AND client_row_id = ?)
                  AND (grace_until <= ? OR EXISTS (SELECT 1 FROM tokens t WHERE t.id = oauth_tokens.device_id AND t.revoked_at IS NOT NULL))`,
            params: [refreshHash, clientRowId, now],
          },
          insert(pair.accessHash, 'access', pair.accessExpiresAt),
          insert(pair.refreshHash, 'refresh', pair.refreshExpiresAt),
          {
            sql: `UPDATE oauth_tokens SET rotated_at = ?, grace_sealed = ?, grace_until = ?
                  WHERE hash = ? AND kind = 'refresh' AND client_row_id = ? AND rotated_at IS NULL AND expires_at > ?
                  AND EXISTS (SELECT 1 FROM tokens t WHERE t.id = oauth_tokens.device_id AND ${deviceLive('t')} AND ${personEnabled('t')})`,
            params: [now, grace.sealed, grace.until, refreshHash, clientRowId, now, now],
          },
        ],
        { audit: opts?.replayAudit, guard: replay, fk: 'create' },
      );
      const old = await getOAuthToken(refreshHash);
      if (old?.kind !== 'refresh' || old.clientRowId !== clientRowId) return { outcome: 'invalid' };
      if (res[2]?.changes) {
        return { outcome: 'rotated', device: (await getToken(old.deviceId)) as TokenRecord };
      }
      if (res[0]?.changes) return { outcome: 'replay', deviceId: old.deviceId };
      if (
        old.rotatedAt !== undefined &&
        old.graceUntil !== undefined &&
        now < old.graceUntil &&
        old.graceSealed
      ) {
        const device = await getToken(old.deviceId);
        const person =
          device &&
          (await one('SELECT disabled_at FROM users WHERE id = ?', [device.userId], (r) => r['disabled_at']));
        if (
          device &&
          person === null &&
          device.revokedAt === undefined &&
          (device.expiresAt === undefined || device.expiresAt > now)
        )
          return { outcome: 'grace', graceSealed: old.graceSealed, device };
      }
      return { outcome: 'invalid' };
    },

    getToken: getOAuthToken,

    async revokeByToken(tokenHash, clientRowId, now, opts) {
      const guard: Guard = {
        sql: `EXISTS (SELECT 1 FROM oauth_tokens o JOIN tokens t ON t.id = o.device_id
                      WHERE o.hash = ? AND o.client_row_id = ? AND ${deviceLive('t')})`,
        params: [tokenHash, clientRowId, now],
      };
      const [res] = await write(
        [
          {
            sql: `UPDATE tokens SET revoked_at = ? WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
                  AND id IN (SELECT device_id FROM oauth_tokens WHERE hash = ? AND client_row_id = ?)`,
            params: [now, now, tokenHash, clientRowId],
          },
          {
            sql: `UPDATE oauth_tokens SET grace_sealed = NULL WHERE grace_sealed IS NOT NULL
                  AND device_id IN (SELECT device_id FROM oauth_tokens WHERE hash = ? AND client_row_id = ?)
                  AND EXISTS (SELECT 1 FROM tokens t WHERE t.id = oauth_tokens.device_id AND t.revoked_at IS NOT NULL)`,
            params: [tokenHash, clientRowId],
          },
        ],
        { audit: opts?.audit, guard },
      );
      return (res?.changes ?? 0) > 0;
    },

    access(accessHash, workspaceSlug, now) {
      // The same joins as `Storage.access`, reached through the access token and its device.
      return one(
        `SELECT ${ACCESS_SELECT}
         FROM oauth_tokens ot
         JOIN tokens t ON t.id = ot.device_id
         JOIN users u ON u.id = t.user_id
         JOIN workspaces w ON w.slug = ? AND w.id = t.workspace_id
         JOIN grants g ON g.workspace_id = w.id AND g.user_id = u.id
         JOIN instances i ON i.id = w.instance_id
         LEFT JOIN credentials c ON c.id = (CASE WHEN w.mode = 'personal' THEN g.credential_id ELSE w.credential_id END)
           AND (
             (w.mode = 'personal' AND c.user_id = u.id AND c.instance_id = w.instance_id AND c.role = w.role)
             OR (w.mode <> 'personal' AND c.user_id IS NULL)
           )
         WHERE ot.hash = ? AND ot.kind = 'access' AND ot.expires_at > ?
           AND t.kind = 'device' AND t.revoked_at IS NULL
           AND (t.expires_at IS NULL OR t.expires_at > ?) AND u.disabled_at IS NULL`,
        [workspaceSlug, accessHash, now, now],
        mapAccess,
      );
    },

    async devicesForUser(userId, now, page) {
      const limit = pageLimit(page);
      const where = [`t.user_id = ?`, deviceLive('t')];
      const params: SqlValue[] = [userId, now];
      if (page?.after !== undefined) {
        const [at, rowId] = decodeCursor('odv', page.after, 'ns') as [number, string];
        where.push('(t.created_at < ? OR (t.created_at = ? AND t.id < ?))');
        params.push(at, at, rowId);
      }
      const rows = await driver.all({
        sql: `SELECT ${selectCols(TOKEN_COLS, 't', 't_')}, ${selectCols(OAUTH_CLIENT_COLS, 'c', 'c_')}
              FROM tokens t JOIN oauth_clients c ON c.id = t.oauth_client_id
              WHERE ${where.join(' AND ')} ORDER BY t.created_at DESC, t.id DESC LIMIT ?`,
        params: [...params, limit + 1],
      });
      const slice = rows.slice(0, limit);
      const last = slice[slice.length - 1];
      return {
        items: slice.map((r) => ({
          device: mapToken(subRow(r, 't_')),
          client: mapOAuthClient(subRow(r, 'c_')),
        })),
        ...(rows.length > limit && last
          ? { next: encodeCursor('odv', [Number(last['t_created_at']), String(last['t_id'])]) }
          : {}),
      };
    },

    async purge(now, before, unusedDcrBefore, max) {
      need(isInt(max) && max > 0, 'oauth.purge max');
      const res = await driver.batch([
        {
          // Sealed grace pairs live only as long as their window, whatever `before` is.
          sql: `UPDATE oauth_tokens SET grace_sealed = NULL WHERE hash IN
                  (SELECT hash FROM oauth_tokens WHERE grace_sealed IS NOT NULL AND grace_until <= ? LIMIT ?)`,
          params: [now, max],
        },
        {
          // Codes stay until dead for the retention, so a late second use still finds the used code and revokes.
          sql: `DELETE FROM oauth_codes WHERE hash IN (SELECT hash FROM oauth_codes WHERE expires_at < ? OR used_at < ? LIMIT ?)`,
          params: [before, before, max],
        },
        {
          // A rotated token stays until its grace has been over for the retention, so a replay still finds it.
          sql: `DELETE FROM oauth_tokens WHERE hash IN (SELECT o.hash FROM oauth_tokens o
                  WHERE o.expires_at < ? OR (o.rotated_at IS NOT NULL AND COALESCE(o.grace_until, o.rotated_at) < ?)
                    OR EXISTS (SELECT 1 FROM tokens t WHERE t.id = o.device_id AND t.revoked_at IS NOT NULL AND t.revoked_at < ?)
                  LIMIT ?)`,
          params: [before, before, before, max],
        },
        {
          // Only DCR clients nobody ever consented to (consent sets `last_used_at`).
          sql: `DELETE FROM oauth_clients WHERE id IN (SELECT c.id FROM oauth_clients c
                  WHERE c.kind = 'dcr' AND c.last_used_at IS NULL AND c.created_at < ?
                    AND NOT EXISTS (SELECT 1 FROM tokens t WHERE t.oauth_client_id = c.id)
                  LIMIT ?)`,
          params: [unusedDcrBefore, max],
        },
        {
          // CIMD rows are cheap to create (any client-id URL): drop the idle ones without a device. A disabled row stays.
          sql: `DELETE FROM oauth_clients WHERE id IN (SELECT c.id FROM oauth_clients c
                  WHERE c.kind = 'cimd' AND c.disabled_at IS NULL AND COALESCE(c.last_used_at, c.created_at) < ?
                    AND NOT EXISTS (SELECT 1 FROM tokens t WHERE t.oauth_client_id = c.id)
                  LIMIT ?)`,
          params: [before, max],
        },
      ]);
      // The first statement clears blobs: it deletes nothing, so it is not counted.
      return res.slice(1).reduce((n, r) => n + r.changes, 0);
    },
  };
}
