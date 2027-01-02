# Architecture

## Deployment modes

| Mode | Host | Credentials | Phase |
|---|---|---|---|
| A. stdio, environment | `mirakl-bridge` (installed) started by the MCP client | `MB_*` variables of the client config | 1 |
| B. stdio, YAML | same, with `MB_CONFIG=path.yaml` | YAML with named connections; secrets as `${ENV}` references | 1 |
| C. serve | `mirakl-bridge serve` (Node, or the container image `ghcr.io/mhidalgo-lab/mirakl-bridge`) for a team, behind a TLS reverse proxy | sealed in SQLite (envelope encryption, master key from the environment); people use device tokens | 2, built |
| D. Worker | Cloudflare Worker, the same `http-app` on D1 | encrypted in D1; people use device tokens | 3, built |
| E. pass-through | C and D without stored credentials | each request brings its own Mirakl key in `X-Mirakl-Authorization`, next to a device token | 2, built (off unless `MB_PASS_THROUGH=true`) |
| F. personal | C and D, workspace mode `personal` | each person stores their own key (sealed, per user and instance); only that person's calls use it | 4, built |

## Request flow (one tool call)

```
MCP client ─ tools/call ─▶ McpServer (SDK v2)          packages/core/src/server.ts
                              │ parseInput (zod) → MB_INPUT_INVALID with a hint, never echoing the value
                              ▼
                          contextFor(request) ──▶ frozen ToolContext   (host: stdio.ts; serve: http-app services.ts)
                              │  requestId, clock, random, logger, budget, limits, connections, services
                              ▼
                          tool handler                packages/core/src/tools/**
                              │ resolve connection → role check → typed query values
                              ▼
                          callMirakl                  packages/core/src/mirakl/client.ts
                              │ buildUrl(operation, role, values) — validated, no raw paths
                              │ authorization: API key | Bearer token | OAuth client credentials (cached token)
                              │ budget.spend() · limiter per credential · timeout · retries (429/502/503/504)
                              │ outboundFetch → configured instance, redirect: manual, byte cap
                              │ status → MbError (400 rejected, 401 auth, 403 forbidden/role, 404 not found…)
                              ▼
                          normalize → shapeResult     packages/core/src/mirakl/normalize.ts, output/**
                              │ summary + notes (ours) · <untrusted-data> blocks (theirs) · structuredContent
                              ▼
                          CallToolResult  (errors: isError + "MB_CODE: message" + _meta)
```

## Request flow over HTTP (team server)

The tool flow above is the same; what changes is how a request becomes a `ToolContext`. `packages/http-app` builds
the Hono app (`createApp`, `app.ts`); the host (`apps/cli/src/serve`) serves it with a small `node:http` adapter and
hands the socket over so the client address comes from the connection, never from a header.

```
client ─ POST /w/<slug>/mcp ─▶ node-http.ts           apps/cli/src/serve/node-http.ts (native Request/Response, streams)
                                │ app.ts middleware, in this order:
                                │   security headers (every response) · Host and Origin check (421/403; /healthz exempt)
                                │   per-request time limit (120 s) · body cap (1 MiB)
                                ▼
                            mcpRoute                  packages/http-app/src/mcp.ts
                                │ 1. address back-off check (auth failures per client address)        → 429
                                │ 2. Bearer token: strict format → SHA-256 → storage.access(hash, slug, now)
                                │    one SQL join: token · user · workspace · grant · instance · credential
                                │    no row, or any inconsistency → the same 401 (+ audit row, failure counter)
                                │ 3. pass-through: X-Mirakl-Authorization only on pass-through workspaces
                                │ 4. per-device and per-person limits (fixed windows in storage)      → 429
                                │ 5. resolveAccess (packages/auth/src/resolver.ts): unseal the credential
                                │    (workspace ∩ grant: groups, customer data, accounting, shop list) → Connection
                                │ 6. instance policy re-checked for this request                       → 503
                                │ 7. tools = catalogue.select(groups, role, cost, shopScoped)
                                ▼
                            a NEW McpServer for this request (createMcpHandler; stateless, ADR-0005)
                                │ contextFor → frozen ToolContext (one connection, budget, shared services)
                                ▼
                            tool handler → callMirakl           the same code as stdio
                                │ upstream gate (packages/core/src/http/upstream-gate.ts): per-credential
                                │ concurrency lease, per-operation pacing, shared back-off after a 429,
                                │ all in storage; refusals are MB_RATE_LIMITED
                                │ shop scope: filter / check / global / hidden (MB_SHOP_NOT_GRANTED)
                                ▼
                            capResponse (answer cap: the response-bytes limit) → onToolCall → audit row (names, ids, counts)
```

`/admin/api/v1/*` is a second route tree on the same app: admin tokens only, JSON only, role rules, a per-token limit,
and every mutation written together with its audit row (`packages/http-app/src/admin`). The `admin` CLI runs that same
tree in process against the local database, or speaks to it over https.

### Sign-in and the panel (Phase 4)

People who sign in use a third route tree on the same app, `packages/http-app/src/panel/`, rendered by
`packages/admin-ui` (Hono JSX, no client framework; it only renders, it has no storage and no `fetch`). Contracts:
[ADR-0022](adr/0022-identity-and-admin-panel.md); operation: [admin panel guide](guide/admin-panel.md).

```
browser ─ GET /auth/start/<provider> ─▶ provider (Google, GitHub, OIDC: code + PKCE + state + nonce; Access: header)
        ◀─ GET /auth/callback/<provider>   packages/auth/src/identity: verify with jose, verified email required
                                │ sign-in policy: bound identity → user · verified email of an invited user → bind
                                │ · allow-listed domain → new member · else the one refusal
                                ▼
                            new session row (hash of the cookie secret, idle and absolute expiry) → __Host-mb_session
browser ─ /account/*, /admin/* ─▶ requireSession → requireRole → requireCsrf (POST) → requireRecentAuth (sensitive)
                                │ the same shared operations as the admin API (packages/http-app/src/admin/ops.ts:
                                │ one OpContext, one role check, one audit row per change)
                                ▼
                            server-rendered page, strict CSP, keyset paging, no upstream text
```

The state between the redirect and the callback travels in a sealed single-use cookie (`__Host-mb_signin`, a key derived
from the master key), so an anonymous visitor writes nothing to storage. For Cloudflare Access the server also asks the
team's `get-identity` endpoint when the person logged in (ADR-0039). Providers are configured by environment only.
Identities and sessions are two tables (migration 3); a person has at most one identity and 20 sessions.

**Personal mode.** A workspace in mode `personal` has an instance and a role but no shared credential. The access query
joins the caller's own credential row (owner, instance and role must agree), so another person's call finds none and
answers `MB_WORKSPACE_UNAVAILABLE`. Keys are stored and deleted by one operation (`admin/personal-keys.ts`) shared by the
admin API and the panel.

### OAuth for MCP clients (Phase 5)

The same app is also an OAuth 2.1 authorization server and the protected resource of every workspace endpoint, built on
the panel's sessions and CSRF. Contracts: [ADR-0023](adr/0023-oauth-for-mcp-clients.md); operation:
[OAuth guide](guide/oauth.md). It is served when a sign-in provider is enabled and `MB_OAUTH` is `true`; otherwise
its paths answer 404.

```
client ─ POST /w/<slug>/mcp (no token) ─▶ 401 + WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/w/<slug>/mcp"
       ─ GET  /.well-known/oauth-protected-resource/w/<slug>/mcp ─▶ { resource, authorization_servers: [origin], scopes: [mirakl:read] }
       ─ GET  /.well-known/oauth-authorization-server            ─▶ endpoints, S256 only, CIMD supported, DCR endpoint only while on
       ─ browser ─▶ GET /oauth/authorize?client_id&redirect_uri&resource&code_challenge&state
                                │ syntax only → no session? sign in (panel) and return here
                                │ client_id is an https address → client-metadata fetch (signed-in person only, allow-list,
                                │ no redirects, 5 s, 16 KiB, private-address check) → oauth_clients row, reused until stale
                                │ redirect_uri must equal a registered one; any failure so far is an error page, never a redirect
                                ▼
                            consent page: verified host (or "not verified" for DCR), return host, workspace, role, groups,
                            data switches, who is signed in; the request sealed in a hidden field (session-bound, 10 min)
       ─ POST /oauth/authorize (Approve, CSRF) ─▶ one guarded batch: new device (tokens row, 90 days, oauth_client_id),
                                revoke the person's earlier device of this app and workspace, store the code (hash, 5 min)
                                ▶ 302 redirect_uri?code&state&iss
       ─ POST /oauth/token (code + verifier) ─▶ mbo_ access token (1 h) + mbr_ refresh token (30 days), both hashed
       ─ POST /w/<slug>/mcp  Authorization: Bearer mbo_… ─▶ hash → oauth_tokens → device (live, enabled person) → grant on
                                this workspace → the same access path as a device token
       ─ POST /oauth/token (refresh) ─▶ rotate in one guarded write; replay of a rotated token revokes the device
       ─ POST /oauth/revoke ─▶ revokes the device: the whole family ends
```

Every OAuth token belongs to one **device**, an ordinary `tokens` row of kind `device`, so the cap of 10, revocation,
grant deletion, rate limits and `last_used_at` work as for a pasted token. A rotated refresh token keeps its successor
pair sealed on its row for 30 seconds (HKDF `mirakl-bridge oauth-grace v1`), so that a client sending the same refresh
token twice at once gets one pair; any later use is a replay. The unauthenticated endpoints are limited with counters
keyed by an HMAC of the address bucket. Code: `packages/auth/src/oauth/` (parsing, PKCE, sealed blobs, the metadata
fetch), `packages/storage/src/oauth.ts` (the guarded writes, migration 4), `packages/http-app/src/mcp.ts` (the bearer),
`packages/http-app/src/admin/oauth.ts` and the panel's Connected apps screen.

## Team-server modules

| Module | Responsibility |
|---|---|
| `packages/storage` | Records (`types.ts`), the schema and forward-only migrations (`migrations.ts`), every query written once over a small async `SqlDriver` (`sql-storage.ts`), keyset paging, ids, SQL-backed shared limits (`limits.ts`). Web runtime. |
| `packages/storage-sqlite` | The `node:sqlite` driver: file mode 0600, WAL, busy timeout, one writer. Node only. |
| `packages/auth` | Envelope encryption (`seal.ts`), master keys (`keyring.ts`), rotation (`rotate.ts`), device and admin tokens (`tokens.ts`), the effective-permission resolver (`resolver.ts`), identity providers, the sign-in policy and sessions (`identity/`), OAuth for MCP clients: request parsing, redirect and client-id rules, PKCE, token formats, sealed blobs, limit keys, the client-metadata fetch (`oauth/`). Web runtime. |
| `packages/admin-ui` | The panel's server-rendered pages, components, client snippets, embedded hashed assets and headers (`PANEL_CSP`). Renders only. Web runtime. |
| `packages/http-app` | The Hono app: routes, Host/Origin and security headers (`security.ts`), token authentication, limits and per-request MCP (`mcp.ts`), audit (`audit.ts`), pass-through, stored-instance policy check (`boot.ts`), the admin API and the shared operations (`admin/`), the panel's routes, session guards and screens (`panel/`), the error codes (`codes.ts`). Web runtime; the host supplies `AppDeps`. |
| `apps/cli/src/serve` | `serve`: environment (`env.ts`), opening storage and verifying secrets and instances at boot (`boot.ts`), the HTTP adapter (`node-http.ts`), the audit purge timer and shutdown (`index.ts`). |
| `apps/cli/src/admin` | The `admin` commands: local or remote transport, secrets only from stdin or the environment. |
| `packages/core` additions | `http/upstream-gate.ts` (shared upstream limits), `mirakl/probe.ts` (credential validation), `mirakl/endpoints.ts` (server URL policy), `grants.ts` and `shopScope` on every tool (shop lists), `MB_SHOP_NOT_GRANTED` and `MB_RATE_LIMITED`. |

Decisions: [ADR-0012](adr/0012-team-hosting.md) (what and why), [ADR-0018](adr/0018-team-server-contracts.md) (the
contracts). Security: [threat model](THREAT_MODEL.md) and the inventories in [security/](security/).

## Core modules

| Module | Responsibility |
|---|---|
| `tool.ts`, `registry.ts` | `defineTool`, groups, roles, cost, annotations; registry lints (names, secret-like arguments, roles, reserved groups) and selection by groups, roles and budget |
| `server.ts` | `buildMcpServer`: tools, prompts, resources, instructions |
| `context.ts` | `ToolContext`, limits, budget, shared services (limiters, reference-data cache, OAuth token cache) |
| `query-cache.ts` | The opt-in query cache: per credential, bounded memory and an optional shared tier (ADR-0025) |
| `errors.ts` | `MbError`, `MB_*` codes, fault classes, tool and protocol error mapping |
| `outbound.ts` | The only `fetch`: no redirects |
| `http/` | capped reads, `Retry-After`, per-credential limiter |
| `mirakl/connection.ts` | connections (instance, role, auth, shop, locale), validation, `ConnectionSet` |
| `mirakl/endpoints.ts` | instance URL and OAuth token URL rules, loopback test endpoint |
| `mirakl/operations.ts` | the typed operation catalogue (code, GET path, roles, parameters) |
| `mirakl/auth.ts` | `Authorization` header per auth kind; OAuth client-credentials exchange and token cache |
| `mirakl/client.ts` | `callMirakl`: URL building, retries, status mapping, sanitised upstream errors |
| `mirakl/normalize.ts` | defensive JSON → rows for orders, lines, shipments, shops, offers; state meanings |
| `output/` | text cleanup, envelope, table/csv/json formats with caps, `shapeResult` |
| `paging.ts` | opaque cursors (offset or page token) bound to tool, connection and filters |
| `tools/` | the tools, by group, and the shared argument vocabulary |

## Connections and roles

A connection is one instance plus one credential: `api-key` (sent as the raw `Authorization` value, the shop API
convention), `bearer` (an operator token) or `oauth2` (operator client credentials exchanged at the Mirakl
authentication server, token cached per credential until shortly before expiry). The role (`operator` or `seller`)
decides which operations and arguments are allowed; the registry only offers tools whose roles exist among the
configured connections, and tools refuse operator-only arguments on seller connections before calling Mirakl.

## Paging

Mirakl uses two styles. Offset paging (`max`, `offset`, `total_count`; orders, shops) and seek paging (`limit`,
`page_token`, `next_page_token`; shipments and newer APIs). Tools expose one contract (`limit`, `cursor`,
`nextCursor`); the cursor carries the offset or the page token, bound to the question.

## What later phases add without touching core

`serve` is the first host that provides its own `contextFor` (one connection per request from storage, per-team budgets
and shared limits), an HTTP transport and auth and storage packages, and it did so without changing what a tool is. The
Cloudflare Worker (Phase 3) hosts the same `http-app` with a D1 driver; identity providers and an admin panel (Phase 4, built) add sign-in on top of the same access model, and OAuth for MCP
clients (Phase 5, built) puts its consent screen on it. Writes arrive as a new tool kind behind an
approval pipeline (ADR-0010).
