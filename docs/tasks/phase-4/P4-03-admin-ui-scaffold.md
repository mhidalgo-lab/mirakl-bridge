---
id: P4-03
title: Admin UI scaffold
status: todo
priority: high
depends: [P4-02]
adr: [0022]
---

## Scope

`packages/admin-ui`: Hono JSX, server-rendered, strict CSP, no third-party scripts, phone-friendly.

## Acceptance

- [ ] CSP without unsafe-inline; works without JavaScript for core flows
