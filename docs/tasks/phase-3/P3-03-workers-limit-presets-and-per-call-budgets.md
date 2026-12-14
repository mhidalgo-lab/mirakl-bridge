---
id: P3-03
title: Workers limit presets and per-call budgets
status: todo
priority: high
depends: [P3-01]
adr: [0009]
---

## Scope

Presets for Free and Paid plans: subrequests, CPU, request budget per tool call, response caps.

## Acceptance

- [ ] A tool whose declared cost exceeds the plan budget is hidden, and `whoami` says which and why
