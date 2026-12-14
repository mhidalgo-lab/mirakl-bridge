---
id: P2-14
title: Pass-through workspaces
status: todo
priority: low
depends: [P2-06, P2-08]
adr: []
---

## Scope

Optional, off by default: each person sends their own shop key or token in a header; the server stores nothing but still enforces budgets, limits and audit.

## Acceptance

- [ ] Header never logged or echoed; never forwarded anywhere but the configured instance
- [ ] Audit rows on the pass-through route
