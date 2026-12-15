---
id: P2-08
title: Audit log
status: done
priority: high
depends: [P2-06]
adr: []
---

## Scope

One row per tool call: who, device, workspace, tool, argument names (not values), outcome, upstream request count, duration. Retention setting and purge.

## Acceptance

- [x] No secret, no upstream text and no customer data in audit rows (`ToolCallEvent.argNames` carries declared argument names only; tested with a sentinel value against every audit column and log line)
- [x] Purge command and retention default documented (`mirakl-bridge admin audit purge [--before DATE]`, owners only; `serve` purges at start and every 6 h; default `MB_AUDIT_RETENTION_DAYS` 90, in docs/guide/self-hosting.md)

## Done on branch `feat/p2-http-mcp`

- One `tool` row per call: action = tool name, outcome `ok`, `error` or `refused` (our own `MB_RATE_LIMITED` and `MB_SHOP_NOT_GRANTED`), user, token, workspace, sorted argument names (undeclared names appear as `(unknown)`), error code, upstream requests, duration, request id, `passThrough`.
- Audit writes never change a tool result: a failure is logged (redacted) and the call is answered. Admin mutations are the opposite and fail closed: they write their audit row as the first statement of the same batch (`MutationOptions.audit`, P2-09).
- `purgeAudit(storage, retentionDays, now, batch)` loops `storage.audit.purge` in batches.

Also done on `feat/p2-cli`: the CLI purge command, the periodic purge in `serve`, and `admin audit list`.
