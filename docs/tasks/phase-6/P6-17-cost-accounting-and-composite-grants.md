---
id: P6-17
title: Cost accounting and composite grants
status: done
priority: medium
depends: [P6-11]
adr: [0009]
---

## Scope

Composite tools need the groups of the tools they call; grant editor and `whoami` warn when they do not; tools hidden by the call budget are named.

## Acceptance

- [x] Lint (`packages/core/test/composites.test.ts`): composites forward facts from the tools they call as codes, never as upstream text
- [x] `whoami` warns per held composite about tools it reads that the caller does not hold, and names tools hidden by the call budget (`structured.compositeGaps`, `structured.hiddenByBudget`)
- [ ] Deferred: the grant editor warning (P2-09, P4-04). The server-side grant-time view comes with the admin API: the same `compositeGaps` helper (`packages/core/src/grants.ts`) takes a granted list and the composites' `reads`, so the editor can call it when a grant is saved.

## Done

Hosts pass the composites and the budget-hidden tool names to tools through `ToolContext.grants` (`buildMcpServer`
option `hiddenByBudget`; the stdio host fills it from `registry.hiddenByBudget`). Conventions: "Composite tools" in
`docs/dev/tool-conventions.md`.

