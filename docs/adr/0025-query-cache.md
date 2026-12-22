# ADR-0025: Query cache (Phase 8)

- Status: accepted
- Date: 2026-12-22

## Context

Reference data, the catalog model and the shop list change rarely and are read often, and every read spends the Mirakl
credential's call allowance, which a team shares. Until now two things were cached, for 10 minutes in one process: the
`list_reference_data` rows and the shop names used to resolve `shop_name`. On Workers, where an isolate sees few
requests, that is close to nothing.

A cache changes what "the current answer" means, and marketplace data kept somewhere is a data-protection matter.

## Decision

**`MB_CACHE`** (`true` or `false`, default `false`) on stdio, `serve` and the Worker turns the query cache on. Off is
the default: results stay as fresh as before unless whoever runs the server chooses otherwise. With it off nothing
changes, the two 10-minute caches above included.

**Cacheability is declared on the `Operation`** (`cache: { ttlMs, shared, keep? }`; only a JSON GET, at most 10 minutes).
Anything not declared is never cached: orders, shipments, offers, messages, returns, documents, imports, exports,
accounting, the seller's own account (A01), the health check and every write.

| Operations | Lifetime | Shared tier |
|---|---|---|
| Reference data: L01, SH12, SH21, RE01, OF61, CH11, AF01 | 10 min | yes |
| Catalog model: H11, PM11, VL11 | 5 min | yes |
| Shop list: S20 | 2 min | no |

S20 also answers bank, billing and contact details; only the fields the tools read are kept and returned.

**The key** is a SHA-256 over the server version, the credential id, the credential itself (secret included), the role,
the instance, the operation and the full request URL (test endpoint override, `shop_id` and `locale` included). Two
credentials never share an entry, a rotated or different (pass-through) key never reads what the old one was answered,
and a key reveals nothing. The resolved shop names are kept under the same kind of key. Callers of one stored credential share entries: it is the same upstream answer, and each
grant's shop allowlist and data switches are applied to it afterwards, as to a fresh one.

**Losing access.** Tokens, grants and users are checked on every request before any tool runs. An HTTP 401 from Mirakl
drops everything cached for the credential, the resolved shop names included; a 403 drops that operation's answers (a
403 to the shop list also the names). A process or isolate drops only what it holds itself. `whoami`'s connection check, the
credential probe and the whole write pipeline (planning, checks, read-back) always ask Mirakl. What cannot be noticed
without asking, a key revoked in Mirakl, is served until the entry expires (10 minutes at most).

**Only complete answers** are stored: HTTP 200 with a JSON object that holds the operation's list. Never errors, empty
or unexpected bodies, or anything in flight (L-201). Identical reads inside one tool call are made once; calls never wait on each other.

**Bounds.** In memory: 200 entries and 8 MiB per process (per isolate), 1 MiB per entry, least recently used first out.
Entries are JSON text, so every reader parses its own copy.

**Shared tier (Workers).** Not used for pass-through connections: what a caller's own key obtained stays in the
process. The Cache API: no new binding, no D1 query (ADR-0020), no cost. Entries go to a named cache
(`mirakl-bridge-query-v1`), apart from the one that serves visitors, under `<MB_PUBLIC_URL>/_mb/query-cache/<digest>`;
the server has no such route. It is local to one Cloudflare location and **does nothing on a `workers.dev` address**,
where the cache is per isolate only. Each Cache API call is a subrequest, so they get what the heaviest read call of the plan
leaves free: one tool call makes at most 2 on the Free preset (the heaviest already uses 48 of 50, the quota query of
ADR-0028 included) and 20 on Paid. D1 was rejected (queries on the hot path), and
KV needs a new binding and its free write allowance is small.

**Reporting.** A result that used cached data has `cache: { hits, ageSeconds }` in `_meta["mirakl-bridge/result"]`
(`ageSeconds` is the oldest used) and a note saying the same, so the model and the person see it.

**No `refresh` argument.** It would change the input of many tools, and a model that can bypass the cache will. The
lifetimes are short; `whoami` checks the credential fresh; turning the cache off is one setting.

## Consequences

- A cache hit spends no call budget and does not pass the limiter or the upstream gate (nor exchange an OAuth token).
  Declared costs stay the worst case. Per-person and per-device request limits still apply.
- With the cache on, a change made in the marketplace shows after up to the lifetime above. The shop name list used to
  resolve `shop_name` is never older than 10 minutes, counted from when Mirakl gave its oldest page.
- `meta.cache` and the note are new output, present only with the cache on. Core gains `ToolContext.cacheUse`,
  `SharedServices.queryCache` and `AppDeps.sharedCache`.
- CPU on the Free plan (serialising an answer on a miss, parsing it on a hit, hashing the key) is not measured.
