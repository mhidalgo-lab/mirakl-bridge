---
id: P6-10
title: Shop name resolution with per-credential cache
status: todo
priority: high
depends: [P6-09]
adr: []
---

## Scope

Accept a shop name where a shop id is taken; fuzzy match over the shop list, cached per credential; ambiguous names return candidates instead of guessing.

## Acceptance

- [ ] Resolution cost counted in the declared cost
