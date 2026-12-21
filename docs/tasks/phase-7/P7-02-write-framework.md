---
id: P7-02
title: Write framework
status: done
priority: high
depends: [P7-01]
adr: []
---

## Scope

`write` tool kind; enablement switches off by default; dry run that shows the exact change; audit intent written before the call and outcome after; approval bound to one attempt (no replay).

## Acceptance

- [ ] Registry refuses a write tool without preview, approval and audit hooks
- [ ] stdio: off unless `MB_WRITES` is set
- [ ] Until P7-09 passes, write tools are experimental: a separate switch (`MB_WRITES_EXPERIMENTAL`, and the same per workspace), off by default; "unverified" stated in each write tool description and on every approval
