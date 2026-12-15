---
id: P3-02
title: D1 adapter and shared migration runner
status: done
priority: high
depends: [P3-01]
adr: []
---

## Scope

`packages/storage-d1` against the shared contract suite; one migration runner for SQLite and D1.

## Acceptance

- [x] Access resolved in one D1 round trip
- [x] Rows written per read call measured and bounded

## Done

`packages/storage-d1` (`openD1Driver`, `openD1Storage`, `meteredD1`); the contract suite runs on D1 under workerd
(`apps/worker/test/storage-contract.test.ts`). The migration runner is the shared `storage.migrate()`; the Worker runs
it once per isolate at boot. Measured (`apps/worker/test/d1-usage.test.ts`): a steady-state read-only tool call with one
upstream request makes 11 D1 round trips and writes 13 rows (limit windows, the gate's lease, the audit row); the test
fails above 12 round trips or 16 rows.
