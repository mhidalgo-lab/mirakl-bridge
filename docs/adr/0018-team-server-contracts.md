# ADR-0018: Team server contracts (Phase 2)

- Status: accepted (the URL list is amended by [ADR-0021](0021-worker-operations.md): `GET /admin/bootstrap` is also served)
- Date: 2026-12-14

## Context

Phase 2 ships `mirakl-bridge serve` (ADR-0012). Its URLs, environment variables, token formats, error codes and
storage layout are public contracts: clients, scripts, Docker deployments and the Phase 3 Worker depend on them.

## Decision

**Packages.** `packages/storage` (web runtime): records, schema, forward-only migrations and every query, written
once over a small async `SqlDriver` (`all`, `run`, atomic `batch`, `close`; no interactive transactions, as on D1).
`packages/storage-sqlite` (Node): the `node:sqlite` driver (WAL, busy timeout, one writer). `packages/auth` (web):
secret sealing, access tokens, the effective-permission resolver. `packages/http-app` (web): the Hono app. The CLI
bundles them; core stays free of storage and HTTP.

**URLs.** `/w/<slug>/mcp` is one workspace's MCP endpoint (Streamable HTTP, stateless, both protocol eras through the
SDK's `createMcpHandler`). `/healthz` answers `ok` and nothing else. `/admin/api/v1/…` is the admin API. Nothing
else is served.

**Tokens.** Device tokens `mbd_` and admin tokens `mba_`, followed by 43 base64url characters (32 random bytes). Sent
as `Authorization: Bearer <token>`. Stored only as the lower-case hex SHA-256 of the whole string; shown once. A
device token opens exactly one workspace for one user; default lifetime 90 days. One live-token cap per token kind: at
most 10 live device tokens and at most 10 live admin tokens per user. Every refusal (unknown, revoked, expired, other workspace, disabled user, no grant) is the same HTTP 401.

**Secrets at rest.** Envelope encryption with Web Crypto: a random 256-bit data key per secret (AES-GCM, 96-bit iv,
the credential id as associated data), wrapped by the master key (AES-GCM). The master key comes from the
environment only, versioned: `MB_MASTER_KEY=v<N>:<base64url of 32 bytes>`; older keys still needed during rotation in
`MB_MASTER_KEY_PREVIOUS` (comma-separated, same format). Rotation re-wraps data keys in resumable batches. A missing,
malformed or wrong key fails closed at boot.

**Access model.** A workspace is one connection (instance + credential + role) with allowed groups and the
customer-data and accounting switches. A grant gives one user a subset of groups, the two switches and, for operator
workspaces only, an optional shop allowlist. Effective = workspace ∩ grant; a switch is on only when both allow it. **Owner-only data switches:** turning
`customerData` or `accounting` ON, for a workspace or for a grant, needs an owner (an admin can switch them off and can
change everything else); the switches reach personal and financial data, so widening them is the owner's decision.
Every tool declares a shop-scope mode: `filter` (shop arguments narrowed to the allowlist, other shops refused before
any request), `check` (single record: the response's shop is checked, a mismatch or missing shop answers
`MB_NOT_FOUND` and nothing of the response is returned), `global` (marketplace reference data) or `hidden` (cannot be
narrowed: not offered to a narrowed grant).

**Pass-through workspaces** (`mode: pass-through`, off unless `MB_PASS_THROUGH=true`): the caller still presents a
device token (identity, grant, limits, audit) and adds its own Mirakl key in `X-Mirakl-Authorization`. The key is
used for that request only, never stored, logged or echoed, and only sent to the workspace's instance.

**Limits.** Pass-through limits are per person, not per key: the counter is `pt:<workspace>:<user>`, so a person cannot
multiply their allowance by presenting several keys. A stored credential's upstream request window is shared fairly:
one user cannot take more than their per-user share of it, so one heavy user does not starve the others. JSON-RPC
batches (an array body) are refused on the MCP endpoint: every request is one call, so every limit, audit row and
cost ceiling counts one call.

**Erasure.** `admin user erase` (`POST /admin/api/v1/users/<id>/erase`, owner only) removes a person without breaking
the audit trail: their tokens are revoked, their grants deleted, their name and email replaced by fixed placeholders and
their per-person limit counters purged; the user id stays, so audit rows keep pointing at a record that no longer says
who it was. It returns the erased user view and cannot be undone. The command asks for confirmation unless `--yes`.

**Error codes added** (tool results): `MB_SHOP_NOT_GRANTED` (caller: a shop outside the grant's allowlist) and
`MB_RATE_LIMITED` (caller: a limit of this server, with the limit's name and when to retry).

**HTTP error codes** (MCP endpoints and admin API, body `{"error":{"code","message","hint"}}`, listed in
`packages/http-app/src/codes.ts`): `MB_UNAUTHENTICATED` (401, every authentication refusal alike), `MB_FORBIDDEN`
(403), `MB_CONFLICT` (409), `MB_PAYLOAD_TOO_LARGE` (413), `MB_UNSUPPORTED_MEDIA_TYPE` (415), `MB_HOST_REFUSED` (421),
`MB_ORIGIN_REFUSED` (403), `MB_REQUEST_TIMEOUT` (504), `MB_RESPONSE_TOO_LARGE` (502), `MB_PASS_THROUGH_NOT_ALLOWED`
(400), `MB_WORKSPACE_UNAVAILABLE` (503), `MB_SERVER_BUSY` (503), plus the tool codes where they fit
(`MB_INPUT_INVALID`, `MB_NOT_FOUND`, `MB_RATE_LIMITED` with `Retry-After`).

**Environment of `serve`.** `MB_DATABASE` (SQLite file path), `MB_MASTER_KEY`, `MB_MASTER_KEY_PREVIOUS`,
`MB_PUBLIC_URL` (the URL clients use; drives Host/Origin checks and HSTS), `MB_LISTEN` (default `127.0.0.1:8787`),
`MB_ALLOWED_INSTANCE_DOMAINS` (custom instance domains besides `*.mirakl.net`), `MB_ALLOW_PRIVATE_ADDRESSES`
(default false), `MB_TRUSTED_PROXIES` (comma-separated IPv4/IPv6 addresses or CIDR ranges of reverse proxies whose
`X-Forwarded-For` is believed; default none: the socket address only), `MB_AUDIT_RETENTION_DAYS` (default 90), `MB_PASS_THROUGH` (default false), `MB_TEST_MODE` (loopback
instances; tests only). The remote admin CLI reads `MB_ADMIN_URL` and `MB_ADMIN_TOKEN`. Secrets are never read from
command-line arguments: stdin or an environment reference. Built-in defaults (not settings in this phase): request body
1 MiB, request time limit 120 s, 300 MCP requests per minute per person, 120 per device token, 120 admin requests per
minute per admin token, 30 authentication failures per minute per client address.

**Client address.** The address used for the authentication-failure limit is the socket's, unless the socket is in
`MB_TRUSTED_PROXIES`: then it is the first untrusted hop of `X-Forwarded-For`, read from the right. A header from any
other socket is ignored (it is the client's to set). When no trustworthy address is known, or when it is loopback or
private and no proxy is configured (so shared by everyone), there is no address: the server then never blocks on it and
only throttles the audit rows of refusals. Every entry of the setting is validated at boot (a bad one stops the server).

**Outbound DNS.** Before every request to a host that is not an IP literal, `serve` resolves the host again (all
addresses, cached 60 s) and refuses when any is private, unless `MB_ALLOW_PRIVATE_ADDRESSES`. At boot a name that cannot
be resolved is reported as a problem of its instance and stops the server (fail closed).

## Consequences

Phase 3 adds a D1 driver and reuses every query and migration. Tools gain a required `shopScope` field. Two error
codes join the stable list.
