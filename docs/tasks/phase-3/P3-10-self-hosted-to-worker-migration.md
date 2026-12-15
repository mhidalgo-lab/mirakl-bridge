---
id: P3-10
title: Self-hosted to Worker migration
status: done
priority: low
depends: [P3-02, P3-05]
adr: [0021]
---

## Scope

Export from SQLite (or a Docker volume) and import into D1 with re-wrapped secrets.

## Acceptance

- [x] Refuses a stale export; documented round trip

## Done

`mirakl-bridge admin export` (SQLite to a 0600 JSON bundle) and `admin import-sql` (re-wraps each data key from the old
master key to the Worker's, nothing decrypted, and writes SQL for `wrangler d1 execute --remote --file`); engine in
`packages/storage/src/transfer.ts`, `rewrapBetween` in `packages/auth/src/seal.ts`, commands in
`apps/cli/src/admin/migrate.ts`. A stale export is refused: schema version differs, older than 24 hours (adjustable),
target not empty, or the source changed while it was read; the SQL enforces the first three against the target itself
(guards named `schema_version_matches`, `export_is_fresh`, `target_is_empty`, one transaction). Round trips:
`apps/cli/test/migrate.test.ts` (SQLite file to a second database and a served tool call) and
`apps/worker/test/migration.test.ts` (to the workerd D1, then a tool call through the Worker). Documented in
[cloudflare.md](../../guide/cloudflare.md#6-moving-from-serve-to-the-worker); contracts in
[ADR-0021](../../adr/0021-worker-operations.md).
