---
id: P8-09
title: Per-grant quotas and usage
status: done
priority: medium
depends: [P2-18]
adr: [0028]
---

## Scope

Daily or monthly call and upstream-request quotas per grant and workspace, with overrides and a usage view.

## Acceptance

- [x] One storage statement per request

## Notes

One statement is added to a call, for grants with a quota only: the check-and-charge; the settlement travels in the audit
row's batch. A grant without a quota costs no extra statement (ADR-0028). Not verified on a deployed Worker: the
D1 query count is measured under workerd (`apps/worker/test/plans.test.ts`).
