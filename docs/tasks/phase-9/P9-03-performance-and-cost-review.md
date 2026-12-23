---
id: P9-03
title: Performance and cost review
status: done
priority: medium
depends: [P8-12]
adr: ["0037"]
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
- Chains, one by one -> 3 reads side by side (stdio; `serve` reads 2, a Worker at its default response cap 1), worst
  case: shop health 8 -> 5 by name and 6 -> 3 for the ranking, what changed
  6 -> 3, orders at risk 4 -> 2, import triage 7 -> 4 (`packages/core/src/mirakl/read-ahead.ts`). Tests compare answers
  and requests with one request in flight, also with one endpoint failing with 403, 404 or 503.
- Bench: `pnpm bench:worker` has the worst cases; upstream and D1 counts of the existing cases did not change.
  `apps/worker/bench/workerd.ts` measures CPU under the local workerd. No CPU gain is claimed.
- Fixed on the way: `report_import_triage` did not say it cut a long error report; `report_what_changed` did not say it
  listed only 100 of the changed shops.

- After two reviews: a read held back after a sibling's 429 is run again only when it had sent nothing; a cached answer
  is no proof of the credential; a team server's report leaves one shared slot free; the reads ahead are bounded to
  24 MiB of responses (6 MiB on a Worker); import triage declares a cost of 7.
- `structuredContent` holds the same rows as the text, with `truncated` and cursors that lose no row (ADR-0037).

## Open

- P3-14 stays open. A short Node profile showed CPU spread over the profiler itself, core, SQLite, the MCP SDK and
  zod: no clear safe win.
- For the tools without a cursor, `structuredContent` rows beyond the cap are reached only with a narrower call
  (ADR-0037).
- The heap a report holds depends on the shape of the bodies; the 24 MiB bound is on response bytes, per call.
- Not measured: a deployed Worker (the staging figures are from P3-09 and P3-13), a real marketplace, CPU and D1
  queries with 429, `update_offers` and the other write tools, `list_accounting_documents`.
