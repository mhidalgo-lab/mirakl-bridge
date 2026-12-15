---
id: P3-06
title: Worker test suite (workerd)
status: done
priority: high
depends: [P3-01]
adr: []
---

## Scope

Core, HTTP app and storage tests under workerd in CI.

## Acceptance

- [x] Same isolation suite as Phase 2 passes on the Worker

## Done

Vitest project `worker` (`apps/worker/vitest.config.ts`, `@cloudflare/vitest-plugin`) runs in `pnpm test`: the Worker's
tests, the storage contract on D1, and 13 Phase 2 HTTP suites (isolation, auth, access, limits, pass-through, MCP,
security, audit, admin…) unchanged, with `@mirakl-bridge/storage-sqlite` aliased to a D1 shim (`test/d1-shim.ts`).
