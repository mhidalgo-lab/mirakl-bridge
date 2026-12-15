---
id: P2-04
title: Access model and effective-permission resolver
status: done
priority: high
depends: [P2-01, P2-03]
adr: [0006, 0013]
---

## Scope

Workspaces and grants. A grant names tool groups, the customer-data switch (ADR-0013) and, for operator connections, an optional shop allowlist. The resolver produces the frozen `ToolContext` for one call (`contextFor`).

## Acceptance

- [x] Effective permission = workspace ∩ grant, computed in one storage round trip (`storage.access`, then `resolveAccess` in `packages/auth/src/resolver.ts`)
- [x] Shop allowlist: tools that take `shop_ids` are narrowed to it and refuse other shop ids before any request
- [x] Marketplace-wide reference tools (hierarchies, attributes, value lists, reference data) stay available
- [x] Single-record tools without a shop filter (`get_order`, `get_offer`) check the shop of the response and refuse on a mismatch or a missing shop (fail closed); nothing from the response is returned
- [x] List tools that cannot be filtered by shop are hidden for that grant, never run unfiltered
- [x] Each tool declares its shop-scope mode (filter, check, global, hidden); the catalogue test fails when one is missing
- [x] Customer data stays off unless both workspace and grant allow it
- [x] Table-driven tests for every combination (core side in `shop-scope.test.ts`; resolver side in `packages/auth/test/resolver.test.ts`, workspace x grant x role x switches x allowlist; end to end in `packages/http-app/test/access.test.ts`)

## Status

Core part done (branch `feat/p2-shop-scope`): `Connection.shopAllowlist`, required `ToolDefinition.shopScope` with the mode table in `docs/dev/tool-conventions.md`, `SelectOptions.shopScoped`, helpers in `tools/common.ts`, and `packages/core/test/shop-scope.test.ts`. The customer-data and accounting switches already come from the connection; a test proves they stay off unless the connection turns them on.

Resolver done (branch `feat/p2-http-mcp`): `resolveAccess(row, keyring, { passThroughKey?, now })` returns `{ connection, groups, shopScoped, userId, tokenId, workspaceId, passThrough }`.

Decisions:
- Connection name = workspace slug when it is a valid connection name; otherwise `w-<slug>` cut to 32 characters (slugs may start with a digit and be 40 long). The name is a label inside one request only.
- Credential id of the connection: the stored credential id (`crd_...`), so limits and the OAuth token cache are shared by everyone using that credential; pass-through: `pt:<workspace id>:<16 hex of SHA-256(key)>`, so limits and caches are per key and the key itself never appears.
- Pass-through auth: the caller's key is an `api-key` for seller workspaces and a `bearer` token for operator workspaces. Its `Secret` shows no hint (`whoami` would otherwise echo the last four characters).
- Groups = workspace groups ∩ grant groups ∩ catalogue groups, minus `writes`; `accounting` only when both accounting switches are on. A seller workspace whose grant has a shop allowlist, a credential/workspace role mismatch, a missing credential or an invalid connection are refused (`ResolveError`); the HTTP layer answers 503 `MB_WORKSPACE_UNAVAILABLE`.
