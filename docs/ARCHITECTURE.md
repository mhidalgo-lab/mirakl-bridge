# Architecture

## Deployment modes

| Mode | Host | Credentials | Phase |
|---|---|---|---|
| A. stdio, environment | `npx mirakl-bridge` started by the MCP client | `MB_*` variables of the client config | 1 |
| B. stdio, YAML | same, with `MB_CONFIG=path.yaml` | YAML with named connections; secrets as `${ENV}` references | 1 |
| C. serve | `mirakl-bridge serve` (Node, Docker) for a team | encrypted in SQLite; people sign in with device tokens | 2 |
| D. Worker | Cloudflare Worker | encrypted in D1; OAuth 2.1 | 3 |
| E. pass-through | C or D without stored credentials | each request brings its own shop key | 2–3 |

## Request flow (one tool call)

```
MCP client ─ tools/call ─▶ McpServer (SDK v2)          packages/core/src/server.ts
                              │ parseInput (zod) → MB_INPUT_INVALID with a hint, never echoing the value
                              ▼
                          contextFor(request) ──▶ frozen ToolContext   (host: apps/cli/src/stdio.ts)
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

## Core modules

| Module | Responsibility |
|---|---|
| `tool.ts`, `registry.ts` | `defineTool`, groups, roles, cost, annotations; registry lints (names, secret-like arguments, roles, reserved groups) and selection by groups, roles and budget |
| `server.ts` | `buildMcpServer`: tools, prompts, resources, instructions |
| `context.ts` | `ToolContext`, limits, budget, shared services (limiters, reference-data cache, OAuth token cache) |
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

`serve` and the Worker provide another `contextFor` (per-person connections from storage, per-team budgets), an HTTP
transport, auth and storage packages. Writes arrive as a new tool kind behind an approval pipeline (ADR-0010).
