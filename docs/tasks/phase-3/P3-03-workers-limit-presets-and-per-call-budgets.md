---
id: P3-03
title: Workers limit presets and per-call budgets
status: done
priority: high
depends: [P3-01]
adr: [0009, 0020]
---

## Scope

Presets for Free and Paid plans: subrequests, CPU, request budget per tool call, response caps.

## Acceptance

- [x] A tool whose declared cost exceeds the plan budget is hidden, and `whoami` says which and why

## Done

`apps/worker/src/plans.ts` (presets, `D1_COST`, `derivedCallBudget`), `MB_PLAN` in `src/env.ts`, ADR-0020. Free: 5 upstream
requests per call and 1 MiB responses; Paid: 20 (up to 100) and 4 MiB (up to 16). The budget comes from the published
limits (RESEARCH.md) and from D1 queries measured with `meteredD1`: 5 per call plus 6 per upstream request. An explicit
`MB_CALL_BUDGET` or `MB_LIMITS_RESPONSE_BYTES` can only tighten the preset. `whoami` gained `budgetReason` (core
`ToolGrants`, `BuildServerOptions`; `AppConfig.budgetReason`). Tests: `apps/worker/test/plans.test.ts`,
`packages/core/test/composites.test.ts`. CPU time (10 ms on Free) is not part of the derivation: P3-09 measures it.
