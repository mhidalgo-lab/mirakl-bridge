# ADR-0028: Per-grant quotas and usage (Phase 8)

- Status: accepted
- Date: 2026-12-22

## Context

The team server limits requests per minute (ADR-0018) and upstream requests per call (ADR-0009). Nothing bounds what
one person uses over a day or a month, on the Mirakl credential everyone shares or on the server's own platform
allowance. P8-09 adds daily and monthly quotas on tool calls and on upstream Mirakl requests, with a view of what was
used. The request path must not grow: one storage statement, holding across processes and Worker isolates.

## Decision

**What a quota is.** Four optional whole numbers from 1: `callsPerDay`, `callsPerMonth`, `upstreamPerDay`,
`upstreamPerMonth`. A workspace holds the default **each of its grants** gets (not a pool the grants share). A grant may
override any field, tighter or looser, or lift it with `"unlimited"`; a field it leaves out follows the workspace. No
quota is set by default, and then behaviour and storage statements are exactly as before. There is no environment
variable: quotas are records, and stdio has none.

**Periods** are UTC calendar days and months.

**What counts.** A `tools/call` naming a tool the caller is offered, whatever its outcome, the two rounds of a write
approval included. `initialize`, discovery, `tools/list`, prompts, completion, resources, pings and calls to tools that
are not offered never count and are never refused, so an exhausted quota does not lock a client out. Requests the panel
or the admin API make are not counted.

**One statement.** `quota_usage` (migration 6) holds one row per grant and UTC day; a month is the sum of its days. The
check and the charge are one `INSERT ... ON CONFLICT` whose condition reads the current counts, so two callers cannot
both take the last unit.

**Upstream requests** are only known after the call. The charge therefore **reserves the tool's declared cost**
(ADR-0009) and admits the call only while `used + reserved <= quota`; a tool of cost 0 is never stopped by an upstream
quota. After the call the reservation is replaced by what was really made (the number in the audit row), in the same
storage batch as that row, so it costs no extra statement. A call the protocol refuses before its tool runs gets the
reservation back.

**Bounds.**

- Tool calls are never over the quota.
- Upstream requests are over it only when calls make more than they declare: retries and OAuth token exchanges spend
  the call budget but are not in a tool's cost. A call can exceed its declaration by at most `MB_CALL_BUDGET - cost`,
  so the total excess is at most that, summed over the calls in flight when the quota is reached. Calls admitted later
  are refused.
- A reservation is conservative: a call is refused when fewer requests are left than its tool *may* make, even if it
  would have made fewer.
- If the settlement is lost (storage failure, an invocation the platform ends), the reservation stays: the count is
  high by it, except for a call that made more than declared, which is then low by the difference.
- A call is counted in the day it was admitted, even if it ends the next day.

**Refusal.** An MCP tool error (like `MB_WRITE_LIMIT`), code `MB_QUOTA_EXCEEDED` (new, caller fault), naming the quota,
its limit and when it resets; when several are full, the one that resets last. Nothing is sent upstream. At most one
audit row per grant and minute (kind `tool`, outcome `refused`). If a set quota cannot be checked the request is
refused (503 `MB_SERVER_BUSY`, fail closed).

**Who sets them.** Owners and admins, for workspace defaults and grant overrides, tighter or looser, like tool groups
and shop lists. Quotas bound use, they do not widen access to data, and an owner-only direction would be hollow: an
admin can create another workspace or grant, which starts with no quota. Changes are audited as `workspace.quotas` and
`grant.quotas`.

**Surfaces (public contract).**

- Admin API: `quotas` on `POST` and `PATCH` of `/workspaces` and `/grants` (in a change: a field left out is kept,
  `null` removes it; grants also take `"unlimited"`), returned on records only when set;
  `GET /workspaces/:id/usage`, a page of grants with the quotas that apply and the counts of the current periods.
- CLI: `--calls-per-day`, `--calls-per-month`, `--upstream-per-day`, `--upstream-per-month` on `workspace add|update`
  (`none` removes) and `grant add|update` (`unlimited`, and `inherit` to remove); `admin workspace usage <slug|id>`.
- Panel: a quota form on the workspace and grant pages, and `/admin/workspaces/:id/usage`.
- `whoami`: when a quota applies, a note and `structuredContent.quota` (`metric`, `period`, `limit`, `remaining`,
  `resetsAt`), this call counted with its declared cost.

**Retention and moving.** Counters hold grant ids and numbers. The existing purge (`serve`'s timer, the Worker's daily
run) deletes those of past months, in the same batch as the expired limit rows, so it adds no query. An export
(ADR-0021) carries the settings and never the counters: after a move, the current periods start at zero.

**Workers (amends ADR-0020).** A call of a grant with a quota makes one more D1 query (6 fixed instead of 5); the
derivation counts it for every plan, since any deployment may set a quota. Free keeps a budget of 5 (43 + 5 fetches =
48 subrequests) and a write ceiling of 4 (44 queries, 48 subrequests).

## Consequences

- Only calls made while a quota applies are counted: a quota set mid-month counts from then on, and the usage view shows
  nothing for people without one.
- Removing a grant and creating it again starts its counts at zero.
- The quota is per grant: a person with grants on two workspaces has two, even on one credential.
- A write approved while quota remained is not sent if the quota is full when the client calls again.
