---
id: P10-03
title: A shareable compatibility report
status: todo
priority: medium
depends: []
adr: []
---

## Scope

One command that produces a sanitised record of what works: version, host (stdio, `serve`, Worker), credential role,
client and its version, and each capability as passed, skipped with a reason, or failed. People can attach it to an
issue, and the maintainer to the [launch checklist](../../dev/launch-checklist.md) and the compatibility matrix.

May come **before 1.0**: it helps to close the open checks. The live suite already has the plan of calls and a table of
statuses (`MB_LIVE_REPORT`, `docs/dev/testing.md`); this brings them to `doctor`, for people without the repository.

## Limits

- Statuses, codes and our own words only: no instance address, id, name or value.
- Read tools only; the calls stay within the ordinary budgets. Nothing is sent anywhere: the person shares the file.

## Open questions

- How the report learns the client and its version: from the MCP handshake on `serve`, by asking on stdio.

## Acceptance

- [ ] `doctor` writes the report (text and JSON)
- [ ] A test proves that nothing upstream reaches it
- [ ] The bug report template asks for it
