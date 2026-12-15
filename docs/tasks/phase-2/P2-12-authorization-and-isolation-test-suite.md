---
id: P2-12
title: Authorization and isolation test suite
status: done
priority: high
depends: [P2-06]
adr: []
---

## Scope

Cross-workspace, cross-user and shop-allowlist isolation tests over HTTP against the fake instance.

## Acceptance

- [x] A device token for workspace A never reaches workspace B
- [x] An operator grant narrowed to shops never returns another shop's order, offer or import
- [x] Seller workspaces refuse operator-only arguments before any request

## Status

Done (branch `test/p2-isolation`): `packages/http-app/test/isolation.test.ts` with its world in `isolation-harness.ts`.
Everything goes through `createApp` with MCP clients of both protocol eras, over two instances (one OAuth, one bearer
credential), a seller workspace, a pass-through workspace and five users; the fake instance is told apart per
credential, so a test can say which credential each request carried.

Covered: every token x workspace x address variant (case, percent-encoding, trailing and double slashes, dot segments,
query strings, fragments, NUL) with byte-identical refusals; admin tokens never open MCP and device tokens never open
the admin API; revoked, expired, disabled, deleted grant, deleted and recreated workspace; tokens bound to user and
workspace; every tool of `tools/list` against every shop or record argument for a narrowed grant, scanned for every
foreign identifier, name and customer value in text, structured content and `_meta`; hidden tools absent and refused by
name; cursors, prompts, resources and argument completion; seller refusals before any request; customer-data and
accounting switches; pass-through keys; credential-keyed caches, OAuth tokens and limits; concurrency; audit rows.

Findings fixed in this task: argument completion offered other shops' names (core `completeShop`); a missing record was
worded differently from a record of another shop in `get_offer`, `get_thread` and `get_import_status`. Open: a call to a
tool that is not offered leaves no audit row (`it.fails` in the suite, marked `P2-12 FINDING`).
