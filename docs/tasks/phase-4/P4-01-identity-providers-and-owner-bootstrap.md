---
id: P4-01
title: Identity providers and owner bootstrap
status: todo
priority: high
depends: [P2-18]
adr: [0022]
---

## Scope

`packages/auth`: Google, GitHub, Cloudflare Access and generic OIDC; one-time owner setup code that never travels in a URL; allowlists and auto-provisioning.

## Acceptance

- [ ] Identities bound atomically; at least one owner always remains
