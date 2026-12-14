---
id: P6-19
title: Consistency pass
status: done
priority: high
depends: [P6-18]
adr: []
---

## Scope

Argument names, output shapes, paging and limits across all tools; tools/list size budget; empty and denied worlds.

## Acceptance

- [x] docs/reference/tools.md regenerated
- [x] Argument names and schemas agree across tools (`consistency.test.ts`); unused vocabulary removed
- [x] Output keys, the "not enabled" note and the coverage note are shared (`notEnabledNote`, `coverageGapNote`)
- [x] tools/list for the default group is under 35 KB
- [x] Every tool is called against an empty and a denied marketplace
