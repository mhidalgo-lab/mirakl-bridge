---
id: P3-01
title: Team server: Cloudflare Worker
status: todo
depends: [P2-01]
adr: [0004, 0005, 0012]
---

## Scope

`apps/worker` on the same Hono app: D1 storage, OAuth 2.1 for MCP clients, Free-plan limits, no shared in-flight
I/O between requests.

## Acceptance

- [ ] Deploy guide; budgets and limits enforced in storage, not per isolate
- [ ] Threat model section for the Worker
