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
