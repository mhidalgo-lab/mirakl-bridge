---
id: P2-06
title: HTTP app (Hono) with per-workspace MCP endpoints
status: done
priority: high
depends: [P2-05]
adr: [0004, 0005]
---

## Scope

`packages/http-app`: Streamable HTTP, stateless, both protocol eras, `/w/<slug>/mcp`; health endpoint that reveals nothing; DNS-rebinding defence; security headers derived from the public URL.

## Acceptance

- [x] Same `packages/core` server as stdio, unchanged
- [x] Host and Origin checks; HSTS when the public URL is https
- [x] Request body and response caps; per-request time limit

## Status

Done on branch `feat/p2-http-mcp` (`packages/http-app`): `createApp(deps)` serves `GET /healthz` (`ok`), `/w/<slug>/mcp` (SDK `createMcpHandler`, stateless, both eras, a fresh server per request) and mounts `adminApi` at `/admin/api/v1`; everything else is a bare 404.

Decisions:
- Host must equal the public URL's host (421) and an `Origin`, when present, its origin (403); `/healthz` is exempt (orchestrators call it by address, it reveals nothing).
- Security headers on every response: `X-Content-Type-Options`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, HSTS only for an https public URL, a restrictive CSP and `X-Frame-Options` on non-MCP responses, no `Server` or `X-Powered-By`.
- Request cap `maxRequestBytes` (413, enforced while reading); response cap `limits.maxResponseBytes` (502, none of the answer sent; MCP answers are read whole, this server is stateless and sends no progress, and a stream that never ends is cut by the time limit); time limit `requestTimeoutMs` (504, plus an `AbortSignal` into the MCP call).
- HTTP-layer errors are JSON `{"error":{"code","message","hint"}}` in our words only; unhandled errors answer a generic 500 and are logged.
- The request time limit does reach the call: `ToolContext.signal` is aborted when it fires, and `callMirakl` (fetch, retries, waits) and the OAuth token exchange stop and end with `MB_UPSTREAM_TIMEOUT`. The call's audit row is still written.
- One JSON-RPC message per request: any JSON array body (batch, also a one-element one) is refused with 400 `MB_INPUT_INVALID` after authentication and the per-device and per-person limits, before the server is built. The current protocol revision has no batching.
- `deps.clientAddress` contract: the real client address, or `undefined`. A loopback, private, link-local or unspecified address is treated as "no real client" (`clientBucket`): the authentication-failure lock-out never keys on it. IPv6 clients are bucketed by /64.
