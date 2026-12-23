---
id: P9-13
title: Security event logging
status: todo
priority: medium
depends: [P9-06]
adr: []
---

## Scope

Open rows of `docs/security/asvs-l2.md`: V16.3.1, V16.3.2, V16.3.3, V16.4.2, V16.4.3.

## Risk

A person probing for access leaves no trace when the panel refuses their role, a CSRF token is wrong, a Host or Origin
is refused, or the admin API refuses a read. The audit table can be changed by whoever can write the database, and it
stays on the same machine.

## Proposed change

- Log a successful MCP authentication that calls no tool (throttled per token) and a token refresh.
- Log one redacted `warn` line (and, for a known person, a throttled `refused` audit row) for those refusals. No
  addresses in the audit log, as today.
- Decide on shipping: an opt-in export of audit rows as log lines or OTLP records, so the operator's log system holds a
  second copy. Tamper evidence (hash chain) only if someone needs it; else record an accepted risk.

## Acceptance

- [ ] Each refusal above leaves a log line, with a test
- [ ] Shipping and tamper evidence are done or recorded as accepted risks
