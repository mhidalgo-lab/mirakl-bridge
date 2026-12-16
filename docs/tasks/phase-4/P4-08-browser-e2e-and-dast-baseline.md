---
id: P4-08
title: Browser E2E and DAST baseline
status: done
priority: medium
depends: [P4-04]
adr: [0022]
---

## Scope

Playwright suite for the panel and a ZAP baseline scan, weekly and on release.

## Acceptance

- [x] Guide screenshots produced by the suite (`pnpm e2e:screenshots`, `docs/guide/img/panel/`)
- [x] Core flows proven in a real browser, with and without JavaScript (`pnpm e2e`, CI job `e2e`)
- [x] No console errors and no CSP violations on the pages the suite visits
- [x] ZAP baseline scan weekly, on release and on demand (`.github/workflows/dast.yml`), signed out and as the owner

## Done

`e2e/` holds the browser suite (Playwright 1.66.0, Chromium). `pnpm e2e` (after `pnpm build`) starts the built `serve`
on a temp SQLite file with the fake marketplace and a loopback fake OpenID Connect provider (`e2e/fake-idp-server.ts`,
built on `FakeIdp`, which now takes an `issuer`), then runs `e2e/panel.spec.ts` in two projects, `js` and `nojs`
(`javaScriptEnabled: false`), each against a fresh stack. The `serve` rule is unchanged and verified: an `http:` issuer
is accepted only on loopback with `MB_TEST_MODE=true`. Flows: sign-in page, first owner with the setup code (a wrong code
is refused), sign-out, re-authentication after an old provider login, instance, credential (a wrong key is refused),
workspace, personal-keys workspace, invited member, grant with the shop picker, a stranger refused, member sign-in, device
token on the connect page and a tool call with it against `/w/<slug>/mcp` (a shop outside the grant is refused), a
personal key, the audit viewer and CSV export, CSRF-less and wrong-token POSTs refused, a member refused on `/admin`.
`pnpm e2e:screenshots` rewrites six guide images (they are embedded in `docs/guide/self-hosting.md`).

DAST: `e2e/stack.ts --serve --suite` plus `e2e/zap.ts` run the ZAP baseline (official image pinned by digest) signed out
and as the owner; `.zap/rules.tsv` ignores only informational alerts, each with its reason. Findings and the product
fix (Permissions-Policy and cross-origin isolation headers) are in `docs/dev/testing.md` and the commit history.
