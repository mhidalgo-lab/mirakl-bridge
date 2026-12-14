---
id: P3-11
title: Optional exact limiter on a Durable Object
status: todo
priority: low
depends: [P3-04]
adr: []
---

## Scope

For teams sharing one operator credential heavily: a Durable Object per credential paces Mirakl calls exactly.

## Acceptance

- [ ] Off by default; `cf:setup` flag; measured on staging
