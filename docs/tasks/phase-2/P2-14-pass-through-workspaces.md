---
id: P2-14
title: Pass-through workspaces
status: done
priority: low
depends: [P2-06, P2-08]
adr: []
---

## Scope

Optional, off by default: each person sends their own shop key or token in a header; the server stores nothing but still enforces budgets, limits and audit.

## Acceptance

- [x] Header never logged or echoed; never forwarded anywhere but the configured instance
- [x] Audit rows on the pass-through route

## Status

Done on branch `feat/p2-http-mcp`. A pass-through workspace is served only with `MB_PASS_THROUGH=true` (else 503 `MB_WORKSPACE_UNAVAILABLE`); the caller still authenticates with a device token and adds its own key in `X-Mirakl-Authorization` (the key itself, no scheme: the server adds `Bearer` for operator workspaces and sends the key as is for seller workspaces).

- The header is validated strictly (1 to 512 characters of `A-Za-z0-9._~+/=:-`); missing or invalid answers the same generic 401 as any refusal, and is audited as a refusal.
- The key is wrapped in `Secret` at once, removed from the request the MCP SDK sees, never logged, audited or echoed (tested with a key the instance accepts and one it refuses), shown without a hint by `whoami`, and sent only to the workspace's instance.
- A stored-mode workspace refuses the header with 400 `MB_PASS_THROUGH_NOT_ALLOWED` rather than ignoring it, so nobody believes their key is in use.
- Limits and the OAuth/gate scoping are per key (`pt:<workspace>:<hash prefix>`); audit rows carry `passThrough: true`.
