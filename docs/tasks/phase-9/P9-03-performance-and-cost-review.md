---
id: P9-03
title: Performance and cost review
status: done
priority: medium
depends: [P8-12]
adr: []
---

## Scope

Worst-case fixtures with paging for composites; longest request chains shortened; Worker CPU per request.

## Acceptance

- [x] Published numbers

## Done

- Published: [docs/reference/performance.md](../../reference/performance.md), tables written by
  `scripts/performance-reference.ts` (`pnpm docs:performance`).
- Worst cases: `packages/core/test/harness/worst-case.ts` and `packages/core/test/performance.test.ts` (requests within
  the declared cost, text rows within the cap, what was cut is said, 429 on every URL within the budget).
- Chains, one by one -> side by side, worst case: shop health 8 -> 5 by name and 6 -> 3 for the ranking, what changed
  6 -> 3, orders at risk 4 -> 2, import triage 7 -> 4 (`packages/core/src/mirakl/read-ahead.ts`). Tests compare answers
  and requests with one request in flight, also with one endpoint failing with 403, 404 or 503.
- Bench: `pnpm bench:worker` has the worst cases; upstream and D1 counts of the existing cases did not change.
  `apps/worker/bench/workerd.ts` measures CPU under the local workerd. No CPU gain is claimed.
- Fixed on the way: `report_import_triage` did not say it cut a long error report; `report_what_changed` did not say it
  listed only 100 of the changed shops.

## Open

- P3-14 stays open. A short Node profile showed CPU spread over the profiler itself, core, SQLite, the MCP SDK and
  zod: no clear safe win.
- `report_import_triage` declares a cost of 8; without retries it makes at most 7 requests.
- `maxOutputRows` caps the text of an answer, not `structuredContent.items`: import triage returns 200 rows there.
- Not measured: a deployed Worker (the staging figures are from P3-09 and P3-13), a real marketplace, CPU and D1
  queries with 429, `update_offers` and the other write tools, `list_accounting_documents`.
