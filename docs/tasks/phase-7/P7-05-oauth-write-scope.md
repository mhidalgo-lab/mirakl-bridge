---
id: P7-05
title: OAuth write scope
status: done
priority: medium
depends: [P7-02, P5-09]
adr: [0024]
---

## Scope

`mcp:write` scope with non-remembered consent and step-up instead of reconnecting.

## Acceptance

- [x] Read-only devices cannot call write tools

## Done

Built with the rest of Phase 7. The scope is `mirakl:write` (`packages/auth/src/oauth/tokens.ts`), granted only by a box
on the consent page that starts unticked. A read-only token that calls a write tool gets 403 `insufficient_scope`, so the
client asks for a new consent instead of reconnecting (`packages/http-app/src/mcp.ts`). Tests:
`packages/http-app/test/oauth-writes.test.ts`.
