---
id: P4-05
title: Audit viewer and usage statistics
status: done
priority: medium
depends: [P4-03]
adr: [0022]
---

## Scope

Filterable audit, CSV export, calls and upstream requests per workspace, tool and person.

## Acceptance

- [x] No upstream text rendered (`panel-audit.test.ts`, "no upstream text on any page": a poisoned fake instance, real tool calls, then the viewer, the usage page and the CSV are scanned)

## Done

- `GET /admin/audit` (filters: kind, action, outcome, person, workspace, error code, period or UTC dates; keyset paging;
  ids resolved to names with one batched lookup per page), `GET /admin/usage`, `POST /admin/audit.csv`.
- Export is a POST with CSRF, not a GET: it writes an `audit.export` row (fail closed) and reads up to 50,000 rows, which a
  cross-site link must not be able to trigger. Streamed in pages of 500, formula-safe, quoted, ends with a `#` comment line
  when capped (rows or scan calls).
- Storage (add only): `audit.search`, `audit.usage`, `directory.names`. Cost bound explained in `sql-storage.ts` and
  `docs/security/logging.md`, tested in `packages/storage/test/audit-search-contract.ts` (both adapters) and
  `packages/storage-sqlite/test/audit-plan.test.ts` (query plans: `audit_at`, no sort, one table read).
- Tests: `packages/http-app/test/panel-audit.test.ts` (also in the worker project), `packages/admin-ui/test/audit-pages.test.tsx`.
