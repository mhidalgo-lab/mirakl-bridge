# Performance and cost

What one tool call costs: requests to Mirakl, the longest chain of requests that wait for each other, D1 queries and
CPU. The tables between "Measured" and "How it was measured" are written by `scripts/performance-reference.ts`.

## Reading the tables

- **Declared cost** is the most requests one call may make without retries and token exchanges
  ([ADR-0009](../adr/0009-budgets-retries-limits.md)). Retries spend the per-call budget, not the cost.
- **Typical** is the call of `apps/worker/bench/cases.ts` on the small fake marketplace. **Worst** is every page full,
  more behind it, every optional read and nothing cached (`packages/core/test/harness/worst-case.ts`).
- **Chain** is how many round trips to Mirakl the call waits for in turn, with `MB_CONCURRENCY=1` and then with 3 (the
  default).
- **D1 queries** are counted on the Node bench, where a driver counts what the Worker would send to D1.
- **workerd CPU** is the CPU time of the local workerd process per call. It includes the local D1, which runs inside
  workerd, and the fake marketplace. It is not what Cloudflare bills. Use it to compare rows, not to size a plan.

## Measured

<!-- measured:start -->
<!-- measured:end -->

## How it was measured

```sh
BENCH_JSON=bench.json pnpm bench:worker                  # requests, chains, D1 queries
node apps/worker/bench/workerd.ts --json after-1.json    # CPU under wrangler dev, Linux only, deploys nothing
pnpm docs:performance --bench bench.json --after after-1.json,after-2.json
```

For a before and after comparison, run `workerd.ts` in a checkout of each version, alternating, and pass the other
one's files as `--before`.

## Limits of these numbers

- The development machine was shared and heavily loaded while they were taken. CPU time of one version varies from run
  to run by the ranges shown. A difference inside those ranges is not a difference.
- `report_shop_health` by name is measured under workerd with the shop names already cached: the Worker keeps them for
  ten minutes. Its requests and chain in the table are the cold ones.
- A 429 makes one more attempt and, on a team server, one more D1 query. The worst-case tests cover a 429 on every
  URL (`packages/core/test/performance.test.ts`): the calls stay within the default budget of 20. CPU and D1 queries
  with 429 were not measured.
- `update_offers` is not in the bench: it needs an approval. It makes at most 11 requests (10 reads and one write),
  one after the other; a test asserts the 10 reads of its plan. Its D1 queries and CPU were not measured; see
  [the write path](../guide/cloudflare-limits.md#writes).
- Nothing here was measured against a real marketplace. Wall time depends mostly on where Mirakl and D1 are.

## Deployed Worker (older measurement)

Not repeated for this version. From the staging bench of December 2026 on a Free plan account, ten rounds, fake
marketplace inside the Worker ([P3-09](../tasks/phase-3/P3-09-cpu-benchmark-and-cost-check.md) and
[P3-13](../tasks/phase-3/P3-13-cpu-per-call-on-workers.md)), CPU p50 as Cloudflare reported it:

- most tools 11 to 13 ms, `whoami` 18 ms, the reports 28 to 37 ms, against the Free plan's 10 ms;
- cold start 25 ms;
- wall time was dominated by D1 round trips, about 170 ms each from a Worker far from its database: a placement region
  near the database cut the largest report from 6.9 s to 1.9 s.

## When the chain stays long

Reads are sent side by side only when that cannot change the answer or spend more
(`packages/core/src/mirakl/read-ahead.ts`):

- **Only the composite reports.** `get_order` (orders, then shipments, documents, field definitions, returns),
  `get_shop` (shop, then documents) and `whoami` (health, then an authenticated read) stop at the first failure that
  is not "not found" or "forbidden", so sending ahead would spend requests they save today. `diagnose_order` needs the
  order ids before the shipments, and stops when there is no order. `update_offers` stops at the first offer it cannot
  update. The second page of a shop name lookup is asked for only when the first says there is one.
- **The first request goes alone.** A refused or paused credential, an unreachable instance or a failing token
  exchange costs what it did before.
- **After a failure nothing more is sent ahead.** What was sent before the failure came back stays sent. This is the
  one difference from one by one. It shows when a request other than the first ends the call (say a 400), or is
  answered 429 with a long `Retry-After`: the requests already out are spent, and parts that the pause would have
  stopped may be read.
- **Tight budgets stay one by one.** Side by side needs room for three attempts of each request, and one to spare.
  On the Free plan (budget 5) no report that is offered runs side by side.
- **No free slot.** A request the shared gate refuses for concurrency is sent again after the others have ended.

A report now holds up to `MB_CONCURRENCY` of a credential's slots for a shorter time, instead of one for longer. Other
calls on the same credential may wait for a slot while it runs.
