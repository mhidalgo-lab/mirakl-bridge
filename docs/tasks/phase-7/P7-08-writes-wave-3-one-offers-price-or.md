---
id: P7-08
title: Writes wave 3: one offer's price or stock
status: todo
priority: medium
depends: [P7-06]
adr: []
---

## Scope

Update price, quantity or state of a few offers by id; never a file import.

## Acceptance

- [ ] Bounded number of offers per call; diff in the preview
- [ ] A price change above a set percentage, or a quantity going to zero, is flagged in the preview and needs its own explicit confirmation
