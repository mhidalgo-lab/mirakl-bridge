---
id: P9-13
title: Security event logging
status: done
priority: medium
depends: [P9-06]
adr: [0040]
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

- [x] Each refusal above leaves a log line, with a test
- [x] Shipping and tamper evidence are done or recorded as accepted risks

## Done

- Refusals (panel role, CSRF, `Host`, `Origin`, admin token of a known person, admin read by role):
  `packages/http-app/src/security-log.ts`. Successful MCP authentication without a tool call and `oauth.refresh`:
  `mcp.ts`, `oauth/token.ts`. Tests: `packages/http-app/test/security-events.test.ts` (also on D1).
- `MB_AUDIT_LOG` copies every stored audit row to standard error (ADR-0040); no hash chain, an accepted risk there.
- After review: the `request refused` line no longer writes the slug unless it is a workspace name, and is throttled;
  throttled lines count what they held back; a token refresh writes at most one row per device and hour; the Worker says
  one line a minute when it refuses plain http.
- D1 cost measured on the test runtime: a known person's first refusal in a minute 2 queries and 7 rows written, repeats
  within an isolate and anonymous refusals nothing, a refresh row 1 query and 5 rows (plus the counter upsert that keeps
  it to one an hour, not measured).

## Open

- No admin API read is owner-only today, so no `<resource>.read` row is written in practice.
- A count of held-back lines is printed with the next line of the same subject. If none follows, it is never printed.
