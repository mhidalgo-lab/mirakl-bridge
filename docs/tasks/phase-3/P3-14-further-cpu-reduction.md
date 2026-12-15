---
id: P3-14
title: Further CPU reduction per call
status: todo
priority: medium
depends: [P3-13]
adr: []
---

## Scope

After P3-13, a simple tool call takes 11–13 ms of CPU on Workers (median), against the Free plan's 10 ms. The rest is
spread across the MCP SDK (its message validation, the per-request server and transport), zod, Hono, WebCrypto, and
Request and Response objects. Find what can go without changing any answer, for example:
- a lighter path for `tools/call` that skips the SDK's own validation of a message we already parsed;
- fewer Request and Response copies on the MCP route;
- less work per call in the audit and limiter writes.

## Acceptance

- [ ] Median CPU per simple tool call under 10 ms on the staging bench (P3-09), answers unchanged
- [ ] Counts unchanged in the CI bench
