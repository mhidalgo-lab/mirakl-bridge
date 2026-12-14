---
id: P2-13
title: Mirakl credential validation
status: todo
priority: medium
depends: [P2-03, P2-04]
adr: [0006]
---

## Scope

On save, probe the credential with a cheap read: does it authenticate, does its kind match the declared role (operator vs shop), which shop does a shop key belong to.

## Acceptance

- [ ] Validation result stored with the sealed credential it checked
- [ ] A role mismatch is refused with a hint
