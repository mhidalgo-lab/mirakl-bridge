# Lessons learned

Principles this project follows, each with the reason and where it is applied. New lessons are appended with the
next number when something surprises us. General MCP lessons come first; Mirakl-specific lessons start at L-100;
lessons for the team hosts (phases 2–3) start at L-200 and are applied when those hosts are built.

## MCP and clients

**L-001 Tool descriptions are the interface.** Models pick tools from names and descriptions alone. Start with the
purpose, name the confusable neighbour, say whether the tool pages, and keep it short. *Applied:* `catalogue.test.ts`
lints, router eval.

**L-002 `tools/list` is paid on every turn.** Every byte of schema and description is context the client re-sends.
Keep a size budget and treat growth as a decision; keep the tool count small and merge near-duplicates behind a
`kind` argument. *Applied:* 24 KB budget in tests and the smoke test; `list_reference_data` and `get_import_status`
take a `kind`.

**L-003 Validate input yourself.** SDK validation errors are generic and may echo the value. Our own validation
names the argument, gives a hint and never echoes. *Applied:* `server.ts`.

**L-004 stdout belongs to the protocol.** One stray `console.log` breaks a stdio client. *Applied:* stderr logger.

**L-005 Errors are results, not crashes.** A tool error returns `isError` with a stable code first in the text
(`MB_CODE: …`), a hint and machine-readable `_meta`, so a model can recover. *Applied:* `errors.ts`.

**L-006 Setup mode beats a crash.** Without configuration the server still starts and offers one tool that explains
what is missing. *Applied:* `stdio.ts`.

**L-007 Configure stdio servers through the client, never through flags.** Secrets in command lines end up in process
lists and shell history. *Applied:* only environment variables and `${ENV}` references.

**L-008 Generate every copy of a client entry from one module, and test the committed copies.** *Applied:*
`snippets.ts`, `plugin-mcp.ts`, `snippets.test.ts`.

**L-009 Annotations are hints most clients ignore.** Safety never depends on them. *Applied:* read-only is enforced by
the registry and the operation catalogue (GET only).

## Tool design

**L-010 Shared argument vocabulary.** The same concept has the same argument name everywhere (`connection`,
`order_id`, `commercial_id`, `shop_ids`, `limit`, `cursor`…). *Applied:* `ARGUMENT_VOCABULARY` lint.

**L-011 Cursors are opaque and bound.** A cursor carries the tool, connection and filters it belongs to and is
refused elsewhere; everything it carries is re-validated. *Applied:* `paging.ts`.

**L-012 Composite tools declare worst-case cost.** *Applied:* `cost` on every tool, asserted in `tools.test.ts`.

**L-013 Report what was read, nothing more.** A diagnosis returns per-check status (pass, attention, fail, unknown,
info) instead of a confident story; a check that could not be made is `unknown`. *Applied:* `diagnose_order`.

**L-014 Never turn missing data into zeros or confident claims.** Fields are read defensively; a wrong type is
absent. *Applied:* `normalize.ts`.

**L-015 Everything that came from upstream is untrusted; make the envelope unforgeable.** *Applied:* `shapeResult`,
`hostile.test.ts` for every tool.

**L-016 Keep identity on every row.** Lines carry their order id; offers carry their product SKU and shop.
*Applied:* `normalize.ts`.

**L-017 Validate at the domain level before calling upstream.** Role mismatches, list sizes, id formats and dates are
refused before a request is spent. *Applied:* `tools/common.ts`, `buildUrl`.

**L-018 A prompt's text names exactly the tools in its `uses`, and its arguments are quoted.** *Applied:*
`prompts.ts`.

## Upstream client

**L-020 Retry only what is safe to retry.** 429, 502, 503, 504 and network errors; full jitter; a small cap; a long
`Retry-After` means give up and say so. *Applied:* `mirakl/client.ts`.

**L-021 Cap bytes before parsing.** *Applied:* `readCapped`.

**L-022 The instance is first-class configuration; credentials never follow redirects.** The upstream URL never
comes from a tool argument, and a 3xx is reported, not followed. *Applied:* `outbound.ts`, `endpoints.ts`.

**L-023 Stay well under the provider's limits.** Per-credential concurrency defaults to 3. *Applied:* `LimiterPool`.

**L-024 Classify errors precisely.** 400 (rejected parameters), 401 (credential), 403 (role or permission), 404 (not
found or API not enabled) need different next steps. *Applied:* `statusError`.

**L-025 Never build upstream requests from strings.** *Applied:* the operation catalogue and `buildUrl`.

## Supply chain and release

**L-030 Pin everything, wait before upgrading.** Exact versions, a minimum release age, SHA-pinned actions.

**L-031 Release is off until someone turns it on.** The pipeline exists and is tested, gated by a repository
variable and an approval environment.

## Mirakl

**L-100 Order id and commercial id are different things.** A customer purchase (commercial id) becomes one order per
seller, each with its own id and state. People quote the commercial id; the API filters by either. *Applied:*
`get_order` and `diagnose_order` take either, the orders resource explains it, not-found hints suggest the other.

**L-101 The role changes what the same endpoint means.** With a shop key, orders and offers are the shop's own; with
an operator credential they are the whole marketplace, and some filters (commercial ids, shop ids) only exist for
the operator. *Applied:* tool `roles`, `operatorOnly`, role-aware `buildUrl`, `whoami`.

**L-102 Two paging styles.** Offset paging with `total_count` on older APIs, page tokens on newer ones. One cursor
contract hides both. *Applied:* `paging.ts`, `search_orders`, `list_shipments`.

**L-103 "Stuck" usually means "waiting for someone else".** Waiting for acceptance is the seller; waiting for debit is
the operator's payment system; shipping is the seller again; an incident is customer and seller. A diagnosis that
names who must act is more useful than the raw state. *Applied:* `diagnose_order`.

**L-104 Not every instance has every API.** Multi-shipment and some reference endpoints can be disabled or forbidden
for a credential; a 404/403 there should degrade one check, not fail the call. *Applied:* `fetchShipments`.

**L-105 Imports are asynchronous and their truth is in the error report.** The status says "failed" or "complete
with errors"; the report says why, line by line, and can be large or binary. *Applied:* `get_import_status` shows the
first lines of text reports and refuses to show binary ones.

**L-106 OAuth tokens come from a separate authentication host per environment.** A test client against the
production authentication host fails with a credential error. *Applied:* token URL restricted to `*.mirakl.net`,
hint in the error, `MB_OAUTH_TOKEN_URL`.

**L-107 Reference data is the decoder ring.** Reason codes, shipping types, carriers, channels and custom fields turn
codes in orders and offers into meaning, and change rarely. *Applied:* `list_reference_data` with a per-connection
cache.

**L-108 Ids in lists must not contain commas.** Many filters take comma-separated lists; a comma inside a value would
change the query. *Applied:* id validation in `tools/common.ts` and `buildUrl`.

## Team hosts (phases 2–3)

**L-200 Treat HTTP as stateless and serve both protocol eras.** No session affinity; every request carries what it
needs.

**L-201 Never share in-flight I/O between requests on Workers.** A promise created in one request cannot be awaited
in another; caches hold completed values only (the OAuth token cache already does).

**L-202 Per-process limits are not deployment-wide.** Budgets and rate limits that must hold across instances live in
storage.

**L-203 Device tokens are random, typed, hashed and shown once; bind each to one workspace.**

**L-204 Envelope encryption for stored credentials; keep the master key away from the data.**

**L-205 Defend local servers against DNS rebinding; derive security headers from the public URL.**

**L-206 Prefer bring-your-own-key (pass-through) when a team does not want a shared credential.**

**L-207 An authentication step that costs upstream calls needs its own budget.** The OAuth exchange already spends
the call budget.
