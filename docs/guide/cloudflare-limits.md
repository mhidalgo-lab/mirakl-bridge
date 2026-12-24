# Limits of the Worker on Cloudflare

How the Worker stays inside Cloudflare's limits and holds people and credentials to theirs. The contracts (setting
and binding names) are in [ADR-0020](../adr/0020-worker-limits.md); the platform figures and their public sources are in
[RESEARCH.md](../RESEARCH.md#cloudflare-platform-limits-phase-3).

## Pick the plan: `MB_PLAN`

Set `MB_PLAN` to `free` (the default) or `paid`, matching the Workers plan of your account.

| | Free | Paid |
|---|---|---|
| Upstream requests per tool call (`MB_CALL_BUDGET`) | 5 | 20 by default, up to 100 |
| Largest upstream response (`MB_LIMITS_RESPONSE_BYTES`) | 1 MiB | 4 MiB by default, up to 16 MiB |

One tool call is one Worker invocation, and a Free invocation may make 50 subrequests, platform calls such as D1
queries included. A call costs about 5 D1 queries and 6 more for every request it makes to Mirakl, so the budget is
sized to keep the worst case (every request answered 429, the first call of a token) under the limit. Tools that can
need more requests than the budget are not offered; ask `whoami` which ones and why. On Free, `report_shop_health`,
`report_import_triage` and `report_what_changed` are among them: they need `MB_PLAN=paid`.

Measured requests, request chains, D1 queries and CPU per tool are in
[performance and cost](../reference/performance.md).

`MB_CALL_BUDGET` and `MB_LIMITS_RESPONSE_BYTES` may lower what the preset gives, never raise it: a value above the
ceiling stops the Worker with a message that names the setting. Free also has 100,000 D1 rows written a day; a call
writes roughly 15 rows, so the allowance is around 6,000 calls a day before D1 refuses writes.

Security events cost little. An anonymous refusal (`Host`, `Origin`) and the `authenticated` log line write nothing to
D1. A refused role, CSRF token or admin token of a known person costs 2 queries and about 7 rows written, at most once a
minute per person and kind. A repeat within one isolate costs nothing; another isolate's first repeat costs one query, the
upsert of the counter. An OAuth token refresh costs one such upsert and, at most once per device and hour, an audit row,
about 5 rows. These figures were measured on the local D1 of the test runtime. `MB_AUDIT_LOG` adds log lines, no D1 work.

A grant with a [quota](self-hosting.md#quotas) costs one more query per call and about two more rows written. The budgets
above already allow for that query.

## Query cache

With `MB_CACHE=true` ([ADR-0025](../adr/0025-query-cache.md)) a cached read costs no D1 query and no request to Mirakl.
Behind a custom domain, answers that hold no shop data are shared between isolates through the Cache API of the
Cloudflare location; each Cache API call is a subrequest, so a tool call makes at most 2 on Free and 20 on Paid. On a
`workers.dev` address the Cache API does nothing and each isolate caches by itself.

## Telemetry

With `MB_OTEL=true` ([self-monitoring](observability.md)) a call also makes one subrequest per signal after its answer.
They come out of what the heaviest call leaves unused, 2 on Free, so no tool is hidden and no budget shrinks.
Telemetry is served first and the query cache gets the rest:

| `MB_OTEL_SIGNALS` | Free: sent | Free: Cache API calls with `MB_CACHE` |
|---|---|---|
| telemetry off | nothing | 2 |
| one signal | that one | 1 |
| two signals | both | 0 |
| all three (default) | `traces`, `metrics` (no `logs`) | 0 |

On Paid every signal is sent and the cache keeps its 20. When a signal is left out the Worker says so in its log at
boot. Encoding uses CPU time that has not been measured on a deployed Worker.

## Writes

Write tools exist only when every write switch is on ([ADR-0024](../adr/0024-opt-in-writes.md)). A call that runs the
write path adds at most 8 D1 queries to the fixed 5: the approval lookup, the remaining allowance, storing or claiming
the pending write and recording the outcome (the client route adds the decision and one more lookup). The writes and the reads
that plan and check them are upstream requests like any other (6 queries each). With D1 queries and fetches counted
together, as for reads, the heaviest write call Free allows is 4 requests: 5 + 2 + 4 x 7 + 8 = 43 queries and 47
subrequests (44 and 48 with a quota). `update_offers`, which may make 11, is offered on Paid only. So on Free a write tool that may make more than 4 requests is not offered, and `whoami` names it, like the
tools above the read budget (`apps/worker/test/plans.test.ts` asserts the arithmetic). Approved writes
are counted per grant and per server in `limit_windows` (`MB_WRITE_LIMIT_GRANT`, `MB_WRITE_LIMIT_DEPLOYMENT`), and the
daily purge deletes pending writes 24 hours after they end, one batch a run. Removing the preview and the request of an
ended write (ADR-0024) costs no extra query or row: it is part of the statement that ends it. The daily purge does it for
writes that only expired, in the same batch as its delete (one more row written for each).

## What holds across isolates

Cloudflare runs your Worker in many isolates at once, and none can see another's memory, so every limit that must hold
for a team lives in D1: the per-person (300 a minute) and per-device (120 a minute) request limits, the failed
authentication limit per client address, and, per Mirakl credential, the number of requests in flight, the pacing
window per operation, each person's share of it and the pause after a Mirakl 429. `apps/worker/test/two-isolates.test.ts`
runs two separate Workers on one database and checks each of them.

## Throttle before authentication (optional)

Requests that fail authentication still cost D1 queries. Two layers can refuse a flood before that:

1. **A rate limiting rule of your zone (WAF)**, for Workers behind a custom domain. In the dashboard, Security, WAF, Rate
   limiting rules, create a rule such as: when the URI path starts with `/w/` or `/admin/`, count requests by IP
   address, 100 requests per 10 seconds, action Block for 10 seconds (the 429 comes from Cloudflare, before the Worker
   and D1). The `workers.dev` address has no zone, so use the binding below there. The numbers are a starting point:
   people behind one office address share it, so keep the limit well above what your team does together.
2. **The Rate Limiting binding of the Worker.** Add to the deployed Worker configuration:

   ```jsonc
   "ratelimits": [
     { "name": "EDGE_RATE_LIMIT", "namespace_id": "1001", "simple": { "limit": 600, "period": 60 } }
   ]
   ```

   The Worker then asks the binding before it boots, keyed by `CF-Connecting-IP`, and answers 429 `MB_RATE_LIMITED`
   with `Retry-After: 10` when it says no. The counters are per Cloudflare location and approximate; the binding is a
   flood guard, not an accounting system. IPv6 clients count by their /64. Without the binding nothing changes.

   The throttle counts every request, authenticated ones included, so size it for the busiest address: a team behind
   one office NAT or proxy shares one allowance, and a limit tuned for strangers will throttle them. The same holds
   for a WAF rule that matches `/w/`.

A request refused by either layer never reaches D1.

## Exact per-credential limits (optional)

When several people share one operator credential heavily, put its gate state in a Durable Object instead of D1: an
object per credential handles one request at a time, so concurrency and pacing are exact and cost no D1 queries (a
tool call then costs the 5 fixed ones however many requests it makes). Bind a SQLite-backed `CredentialLimiter` class as
`LIMITER`:

```jsonc
"durable_objects": { "bindings": [{ "name": "LIMITER", "class_name": "CredentialLimiter" }] },
"migrations": [{ "tag": "v1", "new_sqlite_classes": ["CredentialLimiter"] }]
```

It is off by default. Durable Objects have their own billing (requests and SQLite rows); see Cloudflare's pricing page.
If an object cannot be reached, requests that need it are refused with `MB_RATE_LIMITED`, never sent unchecked.
