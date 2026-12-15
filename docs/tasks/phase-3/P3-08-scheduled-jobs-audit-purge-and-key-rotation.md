---
id: P3-08
title: Scheduled jobs: audit purge and key rotation on D1
status: done
priority: medium
depends: [P3-02]
adr: [0021]
---

## Scope

Cron triggers for retention purge and batched master-key rotation within Free-plan batch sizes.

## Acceptance

- [x] Resumable; unreadable rows reported, not skipped silently

## Done

`apps/worker/src/rotation.ts` and `scheduled.ts`: one Cron Trigger (`*/10 * * * *`, a step every run, the purge in the
03:00 UTC run; one trigger because the Free plan allows 5 per account, found on staging in P3-12). While `MB_MASTER_KEY_PREVIOUS` is set, each step re-wraps at most 8 credentials (`rotateCredentials` gained
`maxRows`/`after`), `2n + 3` D1 queries, inside the Free plan's 10 ms CPU and 50-subrequest limits; the purge adds at most
21. Progress and a cursor live in the `rotation.status` setting, so any isolate resumes. Unreadable credentials are
listed (id, label, code) in the status, logged by id and label, written as an audit row `key.rotate` with outcome
`error`, and shown to admins by `GET /admin/api/v1/key-rotation` and `mirakl-bridge admin key status`; a pass that ends
with some waits an hour unless the key set changes. Order of L-216 documented in
[cloudflare.md](../../guide/cloudflare.md#5-rotating-the-master-key). Tests: `apps/worker/test/rotation.test.ts` (batches,
resume across isolates, query budget, unreadable rows, admin endpoint, both crons).
