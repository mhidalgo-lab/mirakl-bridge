---
id: P3-05
title: Cloudflare setup script
status: todo
priority: medium
depends: [P3-01, P3-02]
adr: []
---

## Scope

`pnpm cf:setup`: creates D1, secrets, master key, first owner link; re-runnable; Windows-friendly.

## Acceptance

- [ ] Idempotent; prints next steps; never prints a secret
