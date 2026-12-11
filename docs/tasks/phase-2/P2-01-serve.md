---
id: P2-01
title: Team server: mirakl-bridge serve (Node/Docker)
status: todo
depends: [P1-06]
adr: [0004, 0005, 0012]
---

## Scope

`packages/http-app` (Hono, Streamable HTTP, stateless, both protocol eras), `packages/auth` (device tokens),
`packages/storage` + `storage-sqlite` (connections, grants, audit), envelope-encrypted credentials, pass-through mode,
`docker/` image, `mirakl-bridge serve` command.

## Acceptance

- [ ] Per-person connection grants (operator vs shops) enforced in `contextFor`
- [ ] Budgets and rate limits per person and per credential
- [ ] DNS-rebinding defence, security headers from the public URL, health endpoint reveals nothing
- [ ] Threat model section for serve
