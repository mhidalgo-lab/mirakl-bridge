---
id: P8-10
title: MCP Tasks for long-running work
status: in-progress
priority: medium
depends: [P6-07]
adr: [0030]
---

## Scope

Asynchronous offer exports and composite reports as MCP Tasks with status notifications; a switch to turn Tasks off.

## Acceptance

- [x] Compare-and-swap on task records
- [x] Verified with MCP Inspector (partly: see notes)
- [ ] Verified with a real client (the maintainer's check)

## Notes

Experimental and off unless `MB_TASKS=true` (ADR-0030). "Status notifications": the SDK (2.6.0) does not implement
`notifications/tasks`, so status is a message the client reads by polling. Not offered on the Worker.

MCP Inspector 2.20.0, CLI, against a local stdio server and a local `serve` with the fake marketplace (2026-12-22):
`--protocol-era modern --method initialize` shows the extension; `--method tools/call --tool-name report_shop_health`
created a task, followed it to the end and printed the result; without `--protocol-era modern` the call was answered
plainly. The CLI refuses `--method tasks/get` and `tasks/cancel` ("Unsupported method"), so those were not checked with
the Inspector (the SDK client tests cover them). The web interface of the Inspector was not tried.
