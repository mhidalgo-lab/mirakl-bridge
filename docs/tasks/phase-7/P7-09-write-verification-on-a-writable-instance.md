---
id: P7-09
title: Write verification on a writable instance
status: blocked
priority: high
depends: [P7-06, P7-07, P7-08]
adr: [0015]
---

## Scope

Each write exercised end to end on a test instance where changes are allowed.

## Acceptance

- [ ] Search for a writable instance starts now (decision 3); until one exists, writes ship experimental (P7-02)
- [ ] When this passes, the experimental label and switch are removed for the verified writes, with a changeset
