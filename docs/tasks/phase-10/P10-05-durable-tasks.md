---
id: P10-05
title: Tasks that survive a restart, and on Workers
status: todo
priority: low
depends: [P8-10]
adr: []
---

## Scope

MCP Tasks (ADR-0030) keep their records in the database, but the work runs in the process that took the call: a restart
loses it, and Workers do not offer Tasks. Run long reads in steps that can resume, with a queue or workflow service on
Workers.

## Limits

- Reads only. A write is never resumed or replayed: an uncertain outcome stays an error (ADR-0024).
- Cancellation, revocation, budgets, quotas and expiry hold at each step as they do now.
- Checkpoints hold positions, not marketplace data, where possible; otherwise sealed and short-lived.

## Open questions

- Whether clients support Tasks well enough to need this. The check with a real client (P8-10) comes first.
- Cost and plan limits of the Cloudflare services.

## Acceptance

- [ ] ADR superseding the Worker part of ADR-0030
- [ ] A killed process loses no task; no step counts twice against a quota
