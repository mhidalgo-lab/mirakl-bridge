---
id: P6-17
title: Cost accounting and composite grants
status: todo
priority: medium
depends: [P6-11]
adr: [0009]
---

## Scope

Composite tools need the groups of the tools they call; grant editor and `whoami` warn when they do not; tools hidden by the call budget are named.

## Acceptance

- [ ] Lint: composites forward facts from the tools they call as codes, never as upstream text
