# Performance and cost

What one tool call costs: requests to Mirakl, the longest chain of requests that wait for each other, D1 queries and
CPU. The tables between "Measured" and "How it was measured" are written by `scripts/performance-reference.ts`.

## Reading the tables

- **Declared cost** is the most requests one call may make without retries and token exchanges
  ([ADR-0009](../adr/0009-budgets-retries-limits.md)). Retries spend the per-call budget, not the cost.
- **Typical / worst:** two figures in one cell are the typical call, then the worst; one figure has no worst case.
  **Typical** is the call of `apps/worker/bench/cases.ts` on the small fake marketplace. **Worst** is every page full,
  more behind it, every optional read and nothing cached (`packages/core/test/harness/worst-case.ts`).
- **Chain** is how many round trips to Mirakl the call waits for in turn, with `MB_CONCURRENCY=1` and then with 3 (the
  default).
- **D1 queries** are counted on the Node bench, where a driver counts what the Worker would send to D1.
- **workerd CPU** is the CPU time of the local workerd process per call. It includes the local D1, which runs inside
  workerd, and the fake marketplace. It is not what Cloudflare bills. Use it to compare rows, not to size a plan.

## Measured

<!-- measured:start -->

Measured 2026-12-23, version 0.8.1 at commit c53654b, Node 24.16.0, 3 x Intel(R) Core(TM) i7-10750H CPU @ 2.60GHz, 12 GiB, linux. CPU: 2 run(s) of `bench/workerd.ts` over every case (median, lowest-highest).

| Tool | Declared cost | Requests, typical / worst | Chain, one by one -> now | D1 queries | workerd CPU ms |
|---|---|---|---|---|---|
| `whoami` | 2 | 2 | 2 -> 2 | 17 | 27.5 (20-35) |
| `search_orders` | 3 | 1 | 1 -> 1 | 11 | 21 (15-27) |
| `get_order` | 5 | 2.1 / 5 | 3 -> 3 / 5 -> 5 | 17.4 / 35 | 27.5 (21-34) / 32 (28-36) |
| `list_shipments` | 1 | 1 | 1 -> 1 | 11 | 21.5 (15-28) |
| `list_returns` | 1 | 1 | 1 -> 1 | 11 | 19.5 (15-24) |
| `diagnose_order` | 2 | 2 / 2 | 2 -> 2 / 2 -> 2 | 17 / 17 | 30 (22-38) / 27 (22-32) |
| `list_shops` | 1 | 1 | 1 -> 1 | 11 | 19 (14-24) |
| `get_shop` | 4 | 2 | 2 -> 2 | 17 | 24 (21-27) |
| `get_product_offers` | 3 | 1 | 1 -> 1 | 11 | 21 (15-27) |
| `get_offer` | 1 | 1 | 1 -> 1 | 11 | 19 (13-25) |
| `list_offers` | 3 | 1 | 1 -> 1 | 11 | 16.5 (16-17) |
| `list_hierarchies` | 1 | 1 | 1 -> 1 | 11 | 21 (17-25) |
| `list_product_attributes` | 1 | 1 | 1 -> 1 | 11 | 18.5 (16-21) |
| `list_value_lists` | 1 | 1 | 1 -> 1 | 11 | 19 (16-22) |
| `list_reference_data` | 1 | 0.1 | 1 -> 1 | 5.4 | 10.5 (8-13) |
| `list_product_imports` | 3 | 1 | 1 -> 1 | 11 | 18 (14-22) |
| `get_import_status` | 2 | 1 | 1 -> 1 | 11 | 18 (15-21) |
| `list_threads` | 1 | 1 | 1 -> 1 | 11 | 17.5 (14-21) |
| `get_thread` | 1 | 1 | 1 -> 1 | 11 | 16 (14-18) |
| `list_accounting_documents` | 3 | not measured | | | |
| `report_shop_health` (worst by name) | 8 | 6 / 8 | 6 -> 3 / 8 -> 5 | 41 / 53 | 46 (43-49) / 48.5 (43-54) |
| `report_shop_health` (worst ranking) | 8 | - / 6 | - / 6 -> 3 | - / 41 | - / 44.5 (44-45) |
| `report_import_triage` | 8 | 2 / 7 | 2 -> 2 / 7 -> 4 | 17 / 47 | 21.5 (20-23) / 57.5 (53-62) |
| `report_orders_at_risk` | 4 | 4 / 4 | 4 -> 2 / 4 -> 2 | 29 / 29 | 30 (26-34) / 38.5 (35-42) |
| `report_what_changed` | 6 | 6 / 6 | 6 -> 3 / 6 -> 3 | 41 / 41 | 38.5 (38-39) / 37.5 (37-38) |
| `confirm_order_shipment` | 3 | not measured | | | |
| `reply_to_thread` | 2 | not measured | | | |
| `open_order_incident` | 4 | not measured | | | |
| `close_order_incident` | 4 | not measured | | | |
| `update_offers` | 11 | not measured | | | |
| `decide_order_lines` | 3 | not measured | | | |
| `update_order_tracking` | 3 | not measured | | | |

CPU before and after sending reads side by side, the same machine, 3 and 3 alternating runs (median, lowest-highest):

| Case | before, ms | after, ms |
|---|---|---|
| report_shop_health | 77 (72-91) | 63 (61-68) |
| report_orders_at_risk | 65 (51-73) | 50 (42-62) |
| report_import_triage | 32 (30-43) | 33 (29-39) |
| report_what_changed | 72 (68-82) | 71 (64-73) |
| diagnose_order (worst) | 45 (39-48) | 40 (38-43) |
| get_order (worst) | 57 (55-62) | 52 (51-55) |
| report_shop_health (worst, by name) | 90 (79-100) | 76 (68-100) |
| report_shop_health (worst, ranking) | 94 (74-110) | 68 (66-77) |
| report_orders_at_risk (worst) | 66 (60-74) | 55 (51-63) |
| report_import_triage (worst) | 96 (82-108) | 79 (78-90) |
| report_what_changed (worst) | 71 (62-79) | 72 (60-77) |

<!-- measured:end -->

## How it was measured

```sh
BENCH_JSON=bench.json pnpm bench:worker                  # requests, chains, D1 queries
node apps/worker/bench/workerd.ts --json full-1.json     # CPU under wrangler dev, Linux only, deploys nothing
pnpm docs:performance --bench bench.json --cpu full-1.json,full-2.json
```

For a before and after comparison, run `workerd.ts --only '^report_|worst'` in a checkout of each version,
alternating, and add `--before <files> --after <files>`. The published runs used `--calls 10`. The "before" side was
the sources before this change with the same bench and fixtures. A comparison run warms fewer cases than a full run, so
its figures are higher than the main table's: compare only within one table.

## Limits of these numbers

- The development machine was shared and heavily loaded (load average 7 to 13 on 3 cores) while CPU was measured.
  CPU time of one version varies from run to run by the ranges shown, and the clock ticks in 10 ms steps.
- **No CPU gain is claimed.** The change sends the same requests and makes the same D1 queries. `get_order` and
  `diagnose_order` did not change and are also 5 ms lower after, so a shift of that size is the machine. Most before
  and after ranges overlap. The rows that are further apart are three runs each: not enough to call it a gain.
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
