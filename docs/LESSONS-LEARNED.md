# Lessons learned

Principles this project follows, each with the reason and where it is applied. New lessons are appended with the
next number when something surprises us. General MCP lessons come first; Mirakl-specific lessons start at L-100;
lessons for the team hosts (phases 2–3) start at L-200; L-200 to L-207 were planned before building and are marked
applied with where; L-208 onwards were learned while building the self-hosted server.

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
needs. *Applied:* `packages/http-app/src/mcp.ts` builds a new `McpServer` per request with the SDK's `createMcpHandler`
(ADR-0005); test "builds a fresh server for every request" in `mcp.test.ts`.

**L-201 Never share in-flight I/O between requests on Workers.** A promise created in one request cannot be awaited
in another; caches hold completed values only (the OAuth token cache already does). *Applied:* `SharedServices` in
`packages/http-app/src/services.ts` (`TtlCache` of completed values, limiters, the gate), the `touched` cache in
`mcp.ts`; no module-level request state (AGENTS.md rule 3).

**L-202 Per-process limits are not deployment-wide.** Budgets and rate limits that must hold across instances live in
storage. *Applied:* `packages/storage/src/limits.ts` (one atomic statement per decision), `packages/core/src/http/upstream-gate.ts`,
tests in `limits.test.ts` and `packages/storage-sqlite/test/driver.test.ts` (two connections share limits).

**L-203 Device tokens are random, typed, hashed and shown once; bind each to one workspace.** *Applied:*
`packages/auth/src/tokens.ts`, the single access query `storage.access(hash, slug, now)` (token, user, workspace by slug,
grant, instance, credential in one join).

**L-204 Envelope encryption for stored credentials; keep the master key away from the data.** *Applied:*
`packages/auth/src/seal.ts` and `keyring.ts` (data key per secret, credential id as associated data, master key only in
the environment, versioned, rotation by re-wrapping); [security/cryptography.md](security/cryptography.md).

**L-205 Defend local servers against DNS rebinding; derive security headers from the public URL.** *Applied:*
`packages/http-app/src/security.ts` (Host and Origin checks, HSTS only for https), `MB_PUBLIC_URL`.

**L-206 Prefer bring-your-own-key (pass-through) when a team does not want a shared credential.** *Applied:* pass-through
workspaces (`mcp.ts`, `resolver.ts`; `X-Mirakl-Authorization`, off unless `MB_PASS_THROUGH=true`).

**L-207 An authentication step that costs upstream calls needs its own budget.** The OAuth exchange already spends
the call budget. *Applied:* the credential probe has a declared cost (`PROBE_COST` in `mirakl/probe.ts`) and runs under a
fresh budget of its own (at most two requests).

**L-208 A framework adapter that swaps the global `Request` and `Response` breaks web-standard handlers.** The Hono Node
adapter replaced the process-global classes with its own, and our app and the MCP SDK, which build native objects, no
longer mixed. A small `node:http` adapter that keeps native objects (about 70 lines) was safer than the dependency, and
also gave us the socket. *Applied:* `apps/cli/src/serve/node-http.ts`.

**L-209 The client address comes from the socket, never from a forwarding header.** A header is the caller's to set, so
limiting by it lets an attacker choose whom to lock out. The cost: behind a reverse proxy all clients share the proxy's
address, so the failure limit must be paired with proxy-level limits (a known limitation, THREAT_MODEL T17). *Applied:*
`clientAddress` in `apps/cli/src/serve/boot.ts`.

**L-210 Every authentication failure answers the same way; the reason is for the operator's log.** Unknown, revoked,
expired, wrong-workspace, disabled and no-grant tokens give one 401 and one body, so a response never confirms that a
token or a user exists. *Applied:* `unauthorized()` in `http.ts`, `refuse()` in `mcp.ts`, the admin frame; tested for every
reason in `auth.test.ts`.

**L-211 Record an admin change and its audit row in one transaction; never let a tool-call audit change a result.** A
change without a record is the worse failure for configuration, a lost row is the lesser one for a read that already
happened. *Applied:* `MutationOptions.audit` in `packages/storage` (the audit row is the first statement of the batch),
`appendAudit` in `audit.ts` (logs and swallows).

**L-212 Limit checks fail closed.** When the store that holds the limits cannot answer, refuse the request (503
`MB_SERVER_BUSY`, or a tool result `MB_RATE_LIMITED` with limit `unavailable`) rather than serving it unmetered. *Applied:*
`busy()` in `mcp.ts`, `failClosed` in `services.ts`; tests in `limits.test.ts`.

**L-213 Check stored configuration against today's policy at start, not only when it was saved.** The policy (allowed
domains, private addresses) can change after an instance was stored; `serve` refuses to start and lists every instance
that no longer fits. Also open every stored secret once at start, so a wrong master key is found at boot and not at the
first tool call. *Applied:* `checkInstances` (`http-app/src/boot.ts`), `verifySecrets` (`apps/cli/src/serve/boot.ts`).

**L-214 Probe a credential before storing it.** A key that does not authenticate, or that authenticates as the other
role, is refused with a hint and nothing is stored; an inconclusive probe stores `unknown` rather than guessing.
*Applied:* `probeCredential` (`mirakl/probe.ts`), `refuseUnusable` in `admin/credentials.ts`.

**L-215 A tool that reads through other tools must narrow or skip each part, never read unfiltered.** A composite report
that includes a one-shop import list would have returned every shop's imports to a person limited to several. Scope is a
required field of every tool (`shopScope`) so a new tool cannot forget it. *Applied:* `packages/core/src/tools/common.ts`,
the registry lint, `shop-scope.test.ts` (one case per tool), the fix in commit "composite reports skip one-shop import
lists for multi-shop grants".

**L-216 Rotate in the order that keeps the server able to open what it reads.** Secrets are opened on every request, so a
server that still has only the old key cannot read secrets already re-wrapped under the new one: give the server both keys
first, then re-wrap, then drop the old one. *Applied:* the order in
[guide/self-hosting.md](guide/self-hosting.md#15-master-key-rotation), `rotate.ts` (resumable, row by row).

**L-217 Documentation commands should be executed, with a secret scan.** Every marked command of the self-hosting guide is
run by `pnpm check:guide` against the fake marketplace, including a real `serve` and the remote admin CLI, and every
output and the server log are scanned for the keys and tokens the session handled. *Applied:* `scripts/check-guide.ts`.

**L-218 A background table nobody purges is a retention bug.** The limiter tables hold client addresses and key
fingerprints and have no purge, though the audit log has one: retention has to be decided for every table that holds
identifiers, including the ones that look like plumbing. *Open:* recorded for the Phase 2 review
([security/data-protection.md](security/data-protection.md)).

**L-219 Single-flight without a shared promise.** On Workers the usual single-flight (keep the pending boot promise
and let every request await it) is exactly the cross-request promise L-201 forbids. Keep the completed result in a
field, and let a request that finds a boot in progress poll that field on its own timers, then boot by itself after a
short wait; a failed boot is a field too, with a growing pause. The same rule removes in-process FIFO queues where one
request waits for another's release: on Workers the shared leases in storage keep the cap instead. *Applied:*
`IsolateBoot` (`apps/worker/src/boot.ts`), `UNQUEUED_LIMITERS` (`packages/core/src/http/limiter.ts`), ADR-0019.

**L-220 Make a shared suite portable by swapping one import, not by forking it.** The Phase 2 HTTP suites build every
app through `openSqliteStorage(':memory:')`; the Worker's test project aliases that one module to a D1 shim that empties
the database per harness, and the same 13 suites run on workerd unchanged. *Applied:* `apps/worker/vitest.config.ts`,
`apps/worker/test/d1-shim.ts`.

**L-221 Account-wide platform quotas are shared with Workers you do not own.** Per-invocation limits can be tested in
isolation; account-wide ones (5 Cron Triggers on the Workers Free plan) depend on whatever else the account runs, and
the first real deploy found the account already full. Use as few account-wide resources as possible: one trigger that
runs every job on its own schedule beats one per job. Recognise the platform's refusal in the setup script and say
what to do, because the tool's own output cuts the reason off. *Applied:* `apps/worker/src/crons.ts` (one trigger),
`scripts/cf/setup.ts` (the Cron Trigger message), ADR-0021.

**L-222 Measure CPU where it is billed, and profile where you can.** The Node bench said 4–6 ms a call; workerd said
11–17 ms for the same code, mostly code not yet compiled in isolates that see few requests. A Node profile still found
the waste (a whole MCP server built per message, a body parsed twice), and fixing it helped on both. Neither number
alone was enough. *Applied:* `apps/worker/bench/` (CI counts, staging CPU), P3-13.

**L-223 A strict referrer policy can break your own form posts.** The panel first sent `Referrer-Policy: no-referrer`.
Browsers then send `Origin: null` on a form POST, and the Origin check (which exists to refuse other sites) refused the
panel's own forms. `same-origin` still sends nothing to other sites and keeps the Origin header on our own pages. The
unit tests missed it because they set the header by hand; the browser suite found it on the first form. *Applied:*
`Referrer-Policy: same-origin` in the panel headers, ADR-0022 (amended), `docs/dev/admin-ui.md`, `e2e/panel.spec.ts`.

**L-224 Parallel agents duplicate helpers, and the integration is where it shows.** Four branches written side by side
each needed the same small things and each wrote them: two `OpContext` types with different fields (one for the
people operations, one for the resource operations), two `listForUser` queries, and a flash code that meant one thing
on one screen and another on a second. Nothing failed in the branch; the merge did (type errors, a wrong message on
screen). Give a shared concept one owner and name it in the task before work splits; after a merge, grep for the
second definition of every type and helper the branches added. *Applied:* one `OpContext` and `makeOpContext` in
`packages/http-app/src/admin/ops.ts` used by the API and the panel; the flash catalogue is one map
(`docs/dev/admin-ui.md`).

**L-225 Google sends `auth_time` only when you ask through `claims`.** Re-authentication needs proof of when the person
last typed their password. Generic OIDC providers honour `max_age=0` and `prompt=login`; Google documents neither, and
returns `auth_time` only when the request carries a `claims` parameter asking for it (and, for some projects, only when
enabled in the project). Without it the round trip is all the server can count. Say so in the guide instead of
promising more than the provider gives. *Applied:* `reauthParams` in `packages/auth/src/identity/google.ts`, the check
in `panel/routes.ts`, [guide/admin-panel.md](guide/admin-panel.md#google), THREAT_MODEL T35.

**L-226 A capability that was safe can become a hole when a new per-person secret arrives.** In Phase 2 an admin could
make a device token for anyone with a grant: harmless, since the grant was the only thing behind it. Phase 4 added
personal keys and owner-only data switches, and the same capability then reached a person's own Mirakl key and data the
switches were meant to keep from admins. Nothing in the old code changed; the review of the new feature found it. When
a feature adds a secret or a switch, list every existing action that acts "as" another person and check each one.
*Applied:* `createToken` in `packages/http-app/src/admin/tokens.ts` (owner-only for someone else, never for a personal
workspace), ADR-0022 amendment, `docs/security/phase-4-review.md` A1.

**L-227 A scanner that follows every link will press sign-out.** The ZAP spider, running as the owner, loaded a page,
found the sign-out form (on every page, with a valid CSRF token) and submitted it, so everything after ran signed out and
the authenticated scan looked clean. Exclude the sign-out path and turn off form submission in the spider, and check in
the run that the session is still alive at the end. *Applied:* `e2e/zap.ts` (`spider.postform=false`, excluded URL),
`docs/dev/testing.md`.

**L-228 Strict refresh-token rotation needs a short grace, and the grace must not mint a second pair.** Rotating a
refresh token on every use and treating any reuse as theft is the safe rule, and real clients break it: they send the
same refresh token twice at once (two tabs, a retry after a timeout), and the second request looks exactly like a
replay. Revoking the family for that locks honest people out. Re-minting a pair for the second request would avoid the
lock-out but leave two live pairs from one rotation, which is what rotation exists to prevent. So the first request
stores its answer, sealed, on the old row for 30 seconds, and a second use by the same client in that window gets the
same pair back. Only a use after the window is a replay. The residual (a thief who is quicker than the owner inside the
window) is written down in the threat model. *Applied:* `rotate` in `packages/storage/src/oauth.ts`, `sealGrace` in
`packages/auth/src/oauth/sealed.ts`, ADR-0023, THREAT_MODEL T42.

**L-229 Reuse the one revocation unit you already have, and make its row useless as a credential.** OAuth needed
per-connection revocation, the cap on live connections, revoke-on-grant-delete and per-device limits, all of which
device tokens already had. Instead of a parallel set, every consent makes an ordinary device row and every OAuth token
points at it, so ending the device ends the whole family and every existing rule applies without new code. The row's own
hash is the hash of random bytes nobody keeps, so the same row can never be presented as a bearer token even though it
sits in the table the MCP endpoint reads. *Applied:* `newDeviceHash` in `packages/auth/src/oauth/tokens.ts`,
`storage.oauth.access` (the lookup goes through `oauth_tokens`), ADR-0023.
