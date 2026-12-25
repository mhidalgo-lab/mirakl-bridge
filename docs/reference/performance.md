# Performance and cost

What one tool call costs: requests to Mirakl, the longest chain of requests that wait for each other, D1 queries and
CPU. The tables between "Measured" and "How it was measured" are written by `scripts/performance-reference.ts`.

## Reading the tables

- **Declared cost** is the most requests one call may make without retries and token exchanges
  ([ADR-0009](../adr/0009-budgets-retries-limits.md)). Retries spend the per-call budget, not the cost.
- **Typical / worst:** two figures in one cell are the typical call, then the worst; one figure has no worst case.
  **Typical** is the call of `apps/worker/bench/cases.ts` on the small fake marketplace. **Worst** is every page full,
  more behind it, every optional read and nothing cached (`packages/core/test/harness/worst-case.ts`).
- **Chain** is how many round trips to Mirakl the call waits for in turn: one by one, and then as a Worker sends them
  with the default settings (4 MiB response cap, `MB_CONCURRENCY=3`). At that cap a Worker's reports read one at a time
  ([Memory](#memory)). `serve` reads 2 side by side and stdio 3: see [Sharing a credential](#sharing-a-credential).
- **D1 queries** are counted on the Node bench, where a driver counts what the Worker would send to D1.
- **workerd CPU** is the CPU time of the local workerd process per call. It includes the local D1, which runs inside
  workerd, and the fake marketplace. It is not what Cloudflare bills. Use it to compare rows, not to size a plan.

## Measured

<!-- measured:start -->

Measured 2026-12-23, version 0.8.1 at commit 2a1f06e, Node 24.16.0, 3 x Intel(R) Core(TM) i7-10750H CPU @ 2.60GHz, 12 GiB, linux. CPU: 2 run(s) of `bench/workerd.ts` over every case (median, lowest-highest).

| Tool | Declared cost | Requests, typical / worst | Chain, one by one -> now | D1 queries | workerd CPU ms |
|---|---|---|---|---|---|
| `whoami` | 2 | 2 | 2 -> 2 | 17 | 34 (33-35) |
| `search_orders` | 3 | 1 | 1 -> 1 | 11 | 26.5 (26-27) |
| `get_order` | 5 | 2.1 / 5 | 3 -> 3 / 5 -> 5 | 17.4 / 35 | 37.5 (36-39) / 50.5 (44-57) |
| `list_shipments` | 1 | 1 | 1 -> 1 | 11 | 27 (27-27) |
| `list_returns` | 1 | 1 | 1 -> 1 | 11 | 23 (21-25) |
| `diagnose_order` | 2 | 2 / 2 | 2 -> 2 / 2 -> 2 | 17 / 17 | 36 (33-39) / 37 (33-41) |
| `list_shops` | 1 | 1 | 1 -> 1 | 11 | 29.5 (27-32) |
| `get_shop` | 4 | 2 | 2 -> 2 | 17 | 38.5 (31-46) |
| `get_product_offers` | 3 | 1 | 1 -> 1 | 11 | 25.5 (24-27) |
| `get_offer` | 1 | 1 | 1 -> 1 | 11 | 24.5 (22-27) |
| `list_offers` | 3 | 1 | 1 -> 1 | 11 | 24 (23-25) |
| `list_hierarchies` | 1 | 1 | 1 -> 1 | 11 | 27 (26-28) |
| `list_product_attributes` | 1 | 1 | 1 -> 1 | 11 | 26 (25-27) |
| `list_value_lists` | 1 | 1 | 1 -> 1 | 11 | 23.5 (23-24) |
| `list_reference_data` | 1 | 0.1 | 1 -> 1 | 5.4 | 14.5 (14-15) |
| `list_product_imports` | 3 | 1 | 1 -> 1 | 11 | 21.5 (20-23) |
| `get_import_status` | 2 | 1 | 1 -> 1 | 11 | 24 (23-25) |
| `list_threads` | 1 | 1 | 1 -> 1 | 11 | 21.5 (21-22) |
| `get_thread` | 1 | 1 | 1 -> 1 | 11 | 19.5 (19-20) |
| `list_accounting_documents` | 3 | not measured | | | |
| `report_shop_health` (worst by name) | 8 | 6 / 8 | 6 -> 6 / 8 -> 8 | 41 / 53 | 66 (63-69) / 74.5 (69-80) |
| `report_shop_health` (worst ranking) | 8 | - / 6 | - / 6 -> 6 | - / 41 | - / 65 (65-65) |
| `report_import_triage` | 7 | 2 / 7 | 2 -> 2 / 7 -> 7 | 17 / 47 | 30 (28-32) / 83.5 (81-86) |
| `report_orders_at_risk` | 5 | 4 / 5 | 4 -> 4 / 5 -> 5 | 29 / 35 | 44.5 (44-45) / 52 (51-53) |
| `report_what_changed` | 6 | 6 / 6 | 6 -> 6 / 6 -> 6 | 41 / 41 | 55.5 (55-56) / 63 (60-66) |
| `confirm_order_shipment` | 3 | not measured | | | |
| `reply_to_thread` | 2 | not measured | | | |
| `open_order_incident` | 4 | not measured | | | |
| `close_order_incident` | 4 | not measured | | | |
| `update_offers` | 11 | not measured | | | |
| `decide_order_lines` | 3 | not measured | | | |
| `update_order_tracking` | 3 | not measured | | | |

<!-- measured:end -->

The CPU column is from two runs at commit 18cfb1b, before a Worker's reports read one at a time at the default response
cap. That changes their chain, not their requests or the work on each answer; the CPU was not measured again with it.
Nor was it for the fifth request `report_orders_at_risk` now makes when more than 100 orders wait to ship.
Later runs on a busier machine were several times higher for tools that had not changed, and are not used.

## How it was measured

```sh
BENCH_JSON=bench.json pnpm bench:worker                  # requests, chains, D1 queries
node apps/worker/bench/workerd.ts --json full-1.json     # CPU under wrangler dev, Linux only, deploys nothing
pnpm docs:performance --bench bench.json --cpu full-1.json,full-2.json
```

`workerd.ts --only '^report_|worst'` with `--before <files> --after <files>` compares two versions from alternating
runs. A comparison made before this change was released showed no difference beyond the noise of the machine, and is
not published: **no CPU gain is claimed**.

## Limits of these numbers

- The development machine was shared and heavily loaded (load average 7 to 13 on 3 cores) while CPU was measured.
  CPU time of one version varies from run to run by the ranges shown, and the clock ticks in 10 ms steps.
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
- **Reads go one at a time until Mirakl has answered one.** A refused or paused credential, an unreachable instance or a
  failing token exchange costs what it did before. An answer from the query cache does not count.
- **After a failure nothing more is sent ahead.** What was sent before the failure came back stays sent. This is the
  one difference from one by one. It shows when a request other than the first ends the call (say a 400), or is
  answered 429 with a long `Retry-After`: the requests already out are spent, and parts that the pause would have
  stopped may be read.
- **Tight budgets stay one by one.** Side by side needs room for three attempts of each request, and one to spare. An
  OAuth token too short-lived to keep doubles that room. On the Free plan (budget 5) no report that is offered runs
  side by side.
- **Large response limits stay one by one**, which on a Worker includes the default 4 MiB. See [Memory](#memory).
- **Held back by the shared gate.** A request refused for lack of a slot, or during the pause after another request's
  429, is sent in its turn after the others have ended, if nothing of it was sent yet. A retry that meets such a pause
  waits it out once (at most 10 s).

## Memory

What is read ahead stays in memory until the report uses it. A call reads ahead only when all its reads, each as large
as `MB_MAX_RESPONSE_BYTES` (on a Worker `MB_LIMITS_RESPONSE_BYTES`) allows, fit a bound on response bytes: 24 MiB over
stdio and `serve`, 6 MiB on a Worker. Import triage keeps the lines it groups, not the report bodies.

The parsed form of a body takes many times its bytes when it holds many small values. Measured live heap above idle,
after a forced collection at each parsed body, Node 24, one report with 2 reads side by side allowed and every JSON
body filled to the response cap:

| Report, bound and response cap | Bodies of short strings | Bodies of small objects |
|---|---|---|
| shop health, 24 MiB (`serve`), 4 MiB | 43 MiB | 121 MiB |
| what changed, 24 MiB (`serve`), 4 MiB | 37 MiB | 103 MiB |
| shop health, 6 MiB (Worker), 4 MiB: one at a time | 13 MiB | 26 MiB |
| what changed, 6 MiB (Worker), 4 MiB: one at a time | 13 MiB | 26 MiB |
| shop health, 6 MiB (Worker), 1 MiB: side by side | 14 MiB | 31 MiB |
| what changed, 6 MiB (Worker), 1 MiB: side by side | 12 MiB | 28 MiB |

A Worker isolate has 128 MiB for everything it serves, so two such reports fit on a Worker. `serve` has no such limit,
but give its container room for this. This is Node's heap, not a measurement of a deployed Worker.

## Sharing a credential

A report reads side by side, so it holds several of a credential's `MB_CONCURRENCY` slots at once, for a shorter time.

| Host | A report holds at most | Another call on the same credential |
|---|---|---|
| stdio | `MB_CONCURRENCY` | waits its turn in the process; it is not refused |
| `serve`, one process | `MB_CONCURRENCY` - 1 (at least 1) | waits its turn in the process; it is not refused |
| Worker, or several `serve` processes | `MB_CONCURRENCY` - 1 (at least 1); a Worker 1 at the default response cap | waits at the shared gate for up to 3 s, then `MB_RATE_LIMITED` |

With the default of 3, one report leaves one slot free. **Two reports at once can hold all three.** A third call is then
refused if no slot frees within 3 s, which takes Mirakl answering slowly. A report held back this way sends the read
again in its turn; if it is refused again, that part is reported as not read. With `MB_CONCURRENCY` 1 or 2 a team
server's reports read one at a time.
