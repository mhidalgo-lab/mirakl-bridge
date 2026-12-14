---
id: P2-06
title: HTTP app (Hono) with per-workspace MCP endpoints
status: todo
priority: high
depends: [P2-05]
adr: [0004, 0005]
---

## Scope

`packages/http-app`: Streamable HTTP, stateless, both protocol eras, `/w/<slug>/mcp`; health endpoint that reveals nothing; DNS-rebinding defence; security headers derived from the public URL.

## Acceptance

- [ ] Same `packages/core` server as stdio, unchanged
- [ ] Host and Origin checks; HSTS when the public URL is https
- [ ] Request body and response caps; per-request time limit
