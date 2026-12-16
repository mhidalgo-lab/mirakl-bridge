---
id: P4-03
title: Admin UI scaffold
status: done
priority: high
depends: [P4-02]
adr: [0022]
---

## Scope

`packages/admin-ui`: Hono JSX, server-rendered, strict CSP, no third-party scripts, phone-friendly.

## Acceptance

- [x] CSP without unsafe-inline (`PANEL_CSP`; every page and component is rendered in tests and checked for inline script, style, handlers and `javascript:` URLs)
- [ ] Works without JavaScript for core flows (every form and link is plain HTML, and confirmation uses a required box; proving the flows end to end belongs to the browser suite, P4-08)

## Done

`packages/admin-ui` (web runtime, Hono JSX; `docs/dev/admin-ui.md`). Assets `assets/panel.css` and `assets/panel.js` are
embedded by `scripts/gen-admin-assets.ts` into `src/assets.generated.ts` (content-hashed names, SRI values); `pnpm lint`
runs `--check` and a scripts test fails when the module is stale. `assetResponse(pathname)` is an exact map lookup for
`/assets/<name>.<hash>.<ext>`. Components: layout with role-aware nav and sign-out, page header, flash, forms, danger
form, secret-once box, keyset table and pager, facts, badges. Flash travels as `?flash=<code>` mapped to a fixed catalogue.
`authPages` implements the sign-in, setup, error and home pages for the HTTP app. `check-runtime-imports` and `check-spdx`
now also read `.tsx`. The Referrer-Policy is `same-origin`, not `no-referrer`: with `no-referrer` browsers send
`Origin: null` on form posts, which the Origin check refuses.
