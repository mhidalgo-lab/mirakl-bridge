// SPDX-License-Identifier: Apache-2.0
// Forward-only schema migrations, SQLite dialect (D1 speaks it too). Never edit a released step: add a new one.
// Conventions: booleans 0/1, lists and objects JSON text, times epoch milliseconds, ids opaque text.

import type { SqlStatement } from './types.ts';

export interface Migration {
  readonly version: number;
  readonly statements: readonly string[];
}

const IN_ROLE = `IN ('operator','seller')`;

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    statements: [
      `CREATE TABLE users (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('owner','admin','member')),
        created_at INTEGER NOT NULL,
        disabled_at INTEGER
      )`,
      `CREATE UNIQUE INDEX users_email ON users (email)`,
      `CREATE INDEX users_page ON users (created_at, id)`,

      `CREATE TABLE instances (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        api_base TEXT NOT NULL,
        token_url TEXT,
        created_at INTEGER NOT NULL
      )`,
      `CREATE UNIQUE INDEX instances_name ON instances (name)`,
      `CREATE INDEX instances_page ON instances (created_at, id)`,

      `CREATE TABLE credentials (
        id TEXT PRIMARY KEY NOT NULL,
        instance_id TEXT NOT NULL REFERENCES instances (id),
        name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role ${IN_ROLE}),
        auth_kind TEXT NOT NULL CHECK (auth_kind IN ('api-key','bearer','oauth2')),
        client_id TEXT,
        sealed TEXT NOT NULL,
        kv INTEGER NOT NULL,
        hint TEXT NOT NULL,
        shop_id INTEGER,
        validation TEXT,
        created_at INTEGER NOT NULL
      )`,
      `CREATE UNIQUE INDEX credentials_instance_name ON credentials (instance_id, name)`,
      `CREATE INDEX credentials_kv ON credentials (kv, created_at, id)`,
      `CREATE INDEX credentials_page ON credentials (created_at, id)`,

      `CREATE TABLE workspaces (
        id TEXT PRIMARY KEY NOT NULL,
        slug TEXT NOT NULL,
        name TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('stored','pass-through')),
        instance_id TEXT NOT NULL REFERENCES instances (id),
        credential_id TEXT REFERENCES credentials (id),
        role TEXT NOT NULL CHECK (role ${IN_ROLE}),
        groups TEXT NOT NULL,
        customer_data INTEGER NOT NULL CHECK (customer_data IN (0,1)),
        accounting INTEGER NOT NULL CHECK (accounting IN (0,1)),
        locale TEXT,
        created_at INTEGER NOT NULL,
        CHECK ((mode = 'stored') = (credential_id IS NOT NULL))
      )`,
      `CREATE UNIQUE INDEX workspaces_slug ON workspaces (slug)`,
      `CREATE INDEX workspaces_instance ON workspaces (instance_id)`,
      `CREATE INDEX workspaces_credential ON workspaces (credential_id)`,
      `CREATE INDEX workspaces_page ON workspaces (created_at, id)`,

      `CREATE TABLE grants (
        id TEXT PRIMARY KEY NOT NULL,
        workspace_id TEXT NOT NULL REFERENCES workspaces (id),
        user_id TEXT NOT NULL REFERENCES users (id),
        groups TEXT NOT NULL,
        customer_data INTEGER NOT NULL CHECK (customer_data IN (0,1)),
        accounting INTEGER NOT NULL CHECK (accounting IN (0,1)),
        shop_ids TEXT,
        created_at INTEGER NOT NULL
      )`,
      `CREATE UNIQUE INDEX grants_workspace_user ON grants (workspace_id, user_id)`,
      `CREATE INDEX grants_user ON grants (user_id)`,
      `CREATE INDEX grants_page ON grants (created_at, id)`,

      // workspace_id has no foreign key on purpose: deleting a workspace revokes its tokens and keeps them for history.
      `CREATE TABLE tokens (
        id TEXT PRIMARY KEY NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('device','admin')),
        user_id TEXT NOT NULL REFERENCES users (id),
        workspace_id TEXT,
        name TEXT NOT NULL,
        hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER,
        revoked_at INTEGER,
        last_used_at INTEGER,
        CHECK ((kind = 'device') = (workspace_id IS NOT NULL))
      )`,
      `CREATE UNIQUE INDEX tokens_hash ON tokens (hash)`,
      `CREATE INDEX tokens_user ON tokens (user_id, kind)`,
      `CREATE INDEX tokens_workspace ON tokens (workspace_id)`,
      `CREATE INDEX tokens_page ON tokens (created_at, id)`,

      `CREATE TABLE audit (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('tool','admin','auth')),
        action TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('ok','error','refused')),
        user_id TEXT,
        token_id TEXT,
        workspace_id TEXT,
        target_id TEXT,
        arg_names TEXT,
        error_code TEXT,
        upstream_requests INTEGER,
        duration_ms INTEGER,
        request_id TEXT,
        pass_through INTEGER CHECK (pass_through IN (0,1))
      )`,
      `CREATE INDEX audit_at ON audit (at)`,
      `CREATE INDEX audit_workspace ON audit (workspace_id, seq)`,
      `CREATE INDEX audit_user ON audit (user_id, seq)`,

      `CREATE TABLE settings (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL
      )`,

      // Shared limits (P2-07)
      `CREATE TABLE limit_windows (
        key TEXT PRIMARY KEY NOT NULL,
        window_start INTEGER NOT NULL,
        count INTEGER NOT NULL,
        allowed INTEGER NOT NULL
      )`,
      `CREATE TABLE limit_leases (
        id TEXT PRIMARY KEY NOT NULL,
        key TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      )`,
      `CREATE INDEX limit_leases_key ON limit_leases (key, expires_at)`,
      `CREATE TABLE limit_backoff (
        key TEXT PRIMARY KEY NOT NULL,
        until INTEGER NOT NULL
      )`,
    ],
  },
  {
    version: 2,
    statements: [
      // The length of a window, so expired windows can be purged (the reset is window_start + window_ms).
      `ALTER TABLE limit_windows ADD COLUMN window_ms INTEGER NOT NULL DEFAULT 3600000`,
    ],
  },
  {
    // ADR-0022: identities and sessions (sign-in), the owner of a personal key, and the personal workspace mode.
    version: 3,
    statements: [
      // One identity per person at most (unique user_id), and one person per identity (unique provider + subject).
      `CREATE TABLE identities (
        id TEXT PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL REFERENCES users (id),
        provider TEXT NOT NULL CHECK (provider IN ('google','github','oidc','cf-access')),
        subject TEXT NOT NULL,
        email TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_sign_in_at INTEGER
      )`,
      `CREATE UNIQUE INDEX identities_provider_subject ON identities (provider, subject)`,
      `CREATE UNIQUE INDEX identities_user ON identities (user_id)`,

      // Only the SHA-256 of the cookie's secret is stored. Never exported (ADR-0021 bundles carry no sessions).
      `CREATE TABLE sessions (
        id TEXT PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL REFERENCES users (id),
        identity_id TEXT NOT NULL REFERENCES identities (id),
        provider TEXT NOT NULL CHECK (provider IN ('google','github','oidc','cf-access')),
        secret_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        authenticated_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      )`,
      `CREATE INDEX sessions_user ON sessions (user_id, created_at, id)`,
      `CREATE INDEX sessions_expiry ON sessions (expires_at)`,
      `CREATE INDEX sessions_identity ON sessions (identity_id)`,

      // SQLite cannot alter a CHECK, so workspaces is rebuilt: 'personal' joins the modes and credential_id is NULL
      // for it as for pass-through. grants references workspaces and foreign keys are enforced (on D1 and on the Node
      // driver). Dropping a referenced table with `PRAGMA defer_foreign_keys` does not work (the implicit DELETE of
      // the DROP counts violations that re-inserting into a renamed copy never clears: the commit fails), and the
      // pragma that switches enforcement off is a no-op inside a transaction. So the child rows are set aside and
      // deleted first, the table is rebuilt while nothing references it, and the rows go back after the rename, when
      // every parent row exists again. No pragma, so the same batch runs on both drivers.
      `CREATE TABLE grants_v3_save AS SELECT id, workspace_id, user_id, "groups", customer_data, accounting, shop_ids, created_at FROM grants`,
      `DELETE FROM grants`,
      `CREATE TABLE workspaces_v3 (
        id TEXT PRIMARY KEY NOT NULL,
        slug TEXT NOT NULL,
        name TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('stored','pass-through','personal')),
        instance_id TEXT NOT NULL REFERENCES instances (id),
        credential_id TEXT REFERENCES credentials (id),
        role TEXT NOT NULL CHECK (role ${IN_ROLE}),
        groups TEXT NOT NULL,
        customer_data INTEGER NOT NULL CHECK (customer_data IN (0,1)),
        accounting INTEGER NOT NULL CHECK (accounting IN (0,1)),
        locale TEXT,
        created_at INTEGER NOT NULL,
        CHECK ((mode = 'stored') = (credential_id IS NOT NULL))
      )`,
      `INSERT INTO workspaces_v3 (id, slug, name, mode, instance_id, credential_id, role, "groups", customer_data, accounting, locale, created_at)
        SELECT id, slug, name, mode, instance_id, credential_id, role, "groups", customer_data, accounting, locale, created_at FROM workspaces`,
      `DROP TABLE workspaces`,
      `ALTER TABLE workspaces_v3 RENAME TO workspaces`,
      `CREATE UNIQUE INDEX workspaces_slug ON workspaces (slug)`,
      `CREATE INDEX workspaces_instance ON workspaces (instance_id)`,
      `CREATE INDEX workspaces_credential ON workspaces (credential_id)`,
      `CREATE INDEX workspaces_page ON workspaces (created_at, id)`,
      `INSERT INTO grants (id, workspace_id, user_id, "groups", customer_data, accounting, shop_ids, created_at)
        SELECT id, workspace_id, user_id, "groups", customer_data, accounting, shop_ids, created_at FROM grants_v3_save`,
      `DROP TABLE grants_v3_save`,

      // A personal key is a credential owned by one person; the grant points at it (P4-07 uses both).
      `ALTER TABLE credentials ADD COLUMN user_id TEXT REFERENCES users (id)`,
      `CREATE INDEX credentials_user ON credentials (user_id)`,
      `ALTER TABLE grants ADD COLUMN credential_id TEXT REFERENCES credentials (id)`,
      `CREATE INDEX grants_credential ON grants (credential_id)`,
    ],
  },
  {
    // ADR-0023: OAuth for MCP clients. Clients first (tokens.oauth_client_id points at them). Every OAuth token and code
    // belongs to a device, a `tokens` row, so revoking the device ends the family. Codes and tokens are never exported
    // (ADR-0021 bundles carry the clients and the device rows only). Plain DDL: no pragma, no rebuild, runs on D1 too.
    version: 4,
    statements: [
      `CREATE TABLE oauth_clients (
        id TEXT PRIMARY KEY NOT NULL,
        client_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('cimd','dcr')),
        name TEXT,
        redirect_uris TEXT NOT NULL,
        auth_method TEXT NOT NULL CHECK (auth_method IN ('none','client_secret_basic','client_secret_post')),
        secret_hash TEXT,
        fetched_at INTEGER,
        stale_at INTEGER,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        disabled_at INTEGER
      )`,
      `CREATE UNIQUE INDEX oauth_clients_client_id ON oauth_clients (client_id)`,
      `CREATE INDEX oauth_clients_page ON oauth_clients (created_at, id)`,
      `CREATE INDEX oauth_clients_kind_page ON oauth_clients (kind, created_at, id)`,

      `CREATE TABLE oauth_codes (
        hash TEXT PRIMARY KEY NOT NULL,
        device_id TEXT NOT NULL REFERENCES tokens (id),
        client_row_id TEXT NOT NULL REFERENCES oauth_clients (id),
        redirect_uri TEXT NOT NULL,
        resource TEXT NOT NULL,
        code_challenge TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      )`,
      `CREATE INDEX oauth_codes_device ON oauth_codes (device_id)`,
      `CREATE INDEX oauth_codes_client ON oauth_codes (client_row_id)`,
      `CREATE INDEX oauth_codes_expiry ON oauth_codes (expires_at)`,

      `CREATE TABLE oauth_tokens (
        hash TEXT PRIMARY KEY NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('access','refresh')),
        device_id TEXT NOT NULL REFERENCES tokens (id),
        client_row_id TEXT NOT NULL REFERENCES oauth_clients (id),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        rotated_at INTEGER,
        grace_sealed TEXT,
        grace_until INTEGER
      )`,
      `CREATE INDEX oauth_tokens_device ON oauth_tokens (device_id)`,
      `CREATE INDEX oauth_tokens_client ON oauth_tokens (client_row_id)`,
      `CREATE INDEX oauth_tokens_expiry ON oauth_tokens (expires_at)`,

      // The device of an OAuth consent names its client. Existing rows stay NULL (plain device tokens).
      `ALTER TABLE tokens ADD COLUMN oauth_client_id TEXT REFERENCES oauth_clients (id)`,
      `CREATE INDEX tokens_oauth_client ON tokens (oauth_client_id)`,
    ],
  },
  {
    // ADR-0024: opt-in writes. The switches (all off), the pending writes a person decides on, and the audit kinds and
    // outcomes writes need. Adding a column with a CHECK is plain DDL; the audit table is rebuilt because SQLite cannot
    // alter its CHECKs (nothing references it, so no foreign key gets in the way, and `seq` is carried over).
    version: 5,
    statements: [
      `ALTER TABLE workspaces ADD COLUMN writes INTEGER NOT NULL DEFAULT 0 CHECK (writes IN (0,1))`,
      `ALTER TABLE workspaces ADD COLUMN writes_experimental INTEGER NOT NULL DEFAULT 0 CHECK (writes_experimental IN (0,1))`,
      `ALTER TABLE workspaces ADD COLUMN approval_policy TEXT NOT NULL DEFAULT 'panel' CHECK (approval_policy IN ('panel','client'))`,
      `ALTER TABLE grants ADD COLUMN writes INTEGER NOT NULL DEFAULT 0 CHECK (writes IN (0,1))`,
      `ALTER TABLE tokens ADD COLUMN writes INTEGER NOT NULL DEFAULT 0 CHECK (writes IN (0,1))`,

      // Transient: never exported (ADR-0021 bundles), purged 24 hours after a write ends. It holds the exact request
      // (possibly reply text), so it has no foreign keys: deleting a person or workspace must not wait for it.
      `CREATE TABLE pending_writes (
        id TEXT PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL,
        token_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        grant_id TEXT NOT NULL,
        tool TEXT NOT NULL,
        connection TEXT NOT NULL,
        operation TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        summary TEXT NOT NULL,
        changes_json TEXT NOT NULL,
        confirmations_json TEXT NOT NULL,
        notes_json TEXT NOT NULL,
        targets_json TEXT NOT NULL,
        request_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending','approved','declined','executing','done')),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        approved_via TEXT CHECK (approved_via IN ('client','panel')),
        approved_at INTEGER,
        outcome TEXT CHECK (outcome IN ('ok','error','unknown')),
        error_code TEXT,
        ended_at INTEGER
      )`,
      `CREATE INDEX pending_writes_user ON pending_writes (user_id, status, expires_at)`,
      `CREATE INDEX pending_writes_expiry ON pending_writes (expires_at)`,
      `CREATE INDEX pending_writes_ended ON pending_writes (ended_at)`,

      `CREATE TABLE audit_v5 (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('tool','admin','auth','write')),
        action TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('ok','error','refused','unknown')),
        user_id TEXT,
        token_id TEXT,
        workspace_id TEXT,
        target_id TEXT,
        arg_names TEXT,
        error_code TEXT,
        upstream_requests INTEGER,
        duration_ms INTEGER,
        request_id TEXT,
        pass_through INTEGER CHECK (pass_through IN (0,1))
      )`,
      `INSERT INTO audit_v5 (seq, at, kind, action, outcome, user_id, token_id, workspace_id, target_id, arg_names, error_code, upstream_requests, duration_ms, request_id, pass_through)
        SELECT seq, at, kind, action, outcome, user_id, token_id, workspace_id, target_id, arg_names, error_code, upstream_requests, duration_ms, request_id, pass_through FROM audit`,
      `DROP TABLE audit`,
      `ALTER TABLE audit_v5 RENAME TO audit`,
      `CREATE INDEX audit_at ON audit (at)`,
      `CREATE INDEX audit_workspace ON audit (workspace_id, seq)`,
      `CREATE INDEX audit_user ON audit (user_id, seq)`,
    ],
  },
  {
    // ADR-0028: quotas. The settings are JSON on the workspace and the grant (NULL: none, so nothing changes); the
    // counters are one row per grant and UTC day, never exported, purged after their month. No foreign key: a deleted
    // grant's counters decide nothing and go with the purge.
    version: 6,
    statements: [
      `ALTER TABLE workspaces ADD COLUMN quotas TEXT`,
      `ALTER TABLE grants ADD COLUMN quotas TEXT`,
      `CREATE TABLE quota_usage (
        grant_id TEXT NOT NULL,
        day INTEGER NOT NULL,
        calls INTEGER NOT NULL,
        upstream INTEGER NOT NULL,
        PRIMARY KEY (grant_id, day)
      )`,
      `CREATE INDEX quota_usage_day ON quota_usage (day)`,
    ],
  },
  {
    // ADR-0030: MCP task records. Short-lived (they expire within minutes), never exported; the result is sealed with
    // the master key. No foreign key: every read joins nothing and filters on the owner's ids, which a deleted row of
    // theirs can no longer present; the purge removes the rest.
    version: 7,
    statements: [
      `CREATE TABLE tasks (
        id TEXT PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL,
        token_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        grant_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        tool TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('working','completed','failed','cancelled')),
        status_message TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        lease_expires_at INTEGER NOT NULL,
        result TEXT
      )`,
      `CREATE INDEX tasks_user ON tasks (user_id, status)`,
      `CREATE INDEX tasks_expiry ON tasks (expires_at)`,
    ],
  },
];

export const SCHEMA_VERSION: number = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

export const MIGRATIONS_TABLE = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY NOT NULL,
  applied_at INTEGER NOT NULL
)`;

export function migrationBatch(m: Migration, appliedAt: number): SqlStatement[] {
  return [
    ...m.statements.map((sql): SqlStatement => ({ sql })),
    {
      sql: 'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)',
      params: [m.version, appliedAt],
    },
  ];
}
