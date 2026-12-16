---
id: P4-01
title: Identity providers and owner bootstrap
status: done
priority: high
depends: [P2-18]
adr: [0022]
---

## Scope

`packages/auth`: Google, GitHub, Cloudflare Access and generic OIDC; one-time owner setup code that never travels in a URL; allowlists and auto-provisioning.

## Acceptance

- [x] Identities bound atomically; at least one owner always remains

## Done

`packages/storage`: migration 3 (`identities`, `sessions`, `credentials.user_id`, `grants.credential_id`, `workspaces`
rebuilt so `mode` accepts `personal`), the guarded bind and provision, the owner-from-setup-code batch
(`bootstrap.claimWithIdentity`), contract tests on SQLite and D1. `packages/auth/src/identity`: Google, generic OIDC
(code, PKCE, state, nonce, `jose`, asymmetric algorithms only), GitHub (primary verified email), Cloudflare Access, the
identity fetch (https, enabled hosts, no redirects, 10 s, 1 MiB, private-address hook), the sign-in policy, the sealed
sign-in state. `packages/http-app/src/panel/routes.ts`: `/auth/sign-in`, `/auth/start`, `/auth/callback`, `/auth/setup`.
`mirakl-bridge admin setup-code`. Tests: `packages/auth/test/identity/*`, `packages/http-app/test/panel-signin.test.ts`
(policy branches, uniform refusals, two concurrent first sign-ins bind once, two redemptions of one code make one owner,
leak scan), `apps/cli/test/admin-local.test.ts`, `serve-env.test.ts`, `apps/worker/test/env.test.ts`. Personal
workspaces are not resolved yet (P4-07).
