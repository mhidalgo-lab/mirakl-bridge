---
id: P8-11
title: Lazy auth and public tool catalogue
status: done
priority: low
depends: [P2-18]
adr: [0032]
---

## Scope

tools/list answers without credentials so registries and directories can index the server.

## Acceptance

- [x] No call reaches Mirakl without a credential

## Result

`MB_PUBLIC_CATALOGUE=true` serves `/catalogue/mcp` on `serve` and the Worker (ADR-0032). stdio is unchanged. Not
checked: that any particular registry or directory indexes it.
