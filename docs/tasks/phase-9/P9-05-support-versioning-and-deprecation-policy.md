---
id: P9-05
title: Support, versioning and deprecation policy
status: done
priority: medium
depends: [P8-12]
adr: [35]
---

## Scope

What 1.0 freezes (tool names, arguments, output, env names), deprecation windows, backport path.

## Acceptance

- [x] SECURITY.md and support policy linked from README

## Done

- [ADR-0035](../../adr/0035-public-contract-and-support.md): what 1.0 freezes, what it does not, breaking changes,
  deprecation, support windows (owner's decisions of 2026-12-23).
- [Support policy](../../reference/support.md) and `SECURITY.md` (supported versions and scope brought up to date),
  both linked from the README. The README's "v1 only reads" bullet now says read-only by default.
- Guard: `apps/cli/test/contract.test.ts` compares the registries with `docs/reference/contract.txt`; it has tests for
  a removed argument, a narrowed enum and a newly required argument.

## Open

- The guard does not see admin API response fields, HTTP paths outside the admin API, accepted values of most settings
  and flags, or result fields the fixture calls never produce (ADR-0035).
- No decision yet on: a security fix or an upstream removal that breaks the contract; raising the minimum Node.js
  version; telemetry metric and attribute names.
