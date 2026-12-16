# Admin UI (`packages/admin-ui`)

The panel is server-rendered Hono JSX with no client framework (ADR-0022). The package only renders: no storage, no
`fetch`, no sessions. Routing, sessions, CSRF checks and the operations behind each form live in
`packages/http-app/src/panel/`. The package is web runtime (ADR-0004) and depends on `hono` only.

## Rules

1. **Escape everything.** Hono JSX escapes text and attributes. Never use `raw()`, the `html` helper or
   `dangerouslySetInnerHTML`. Every `href`/`action` built from data goes through `localHref` (the components do it):
   it accepts only same-origin paths, so `javascript:` and other origins cannot appear.
2. **Nothing inline.** The CSP (`PANEL_CSP`) allows only same-origin script and style: no `<script>` or `<style>`
   blocks, no `style=`, no `on*=`. `test/pages.test.tsx` renders every page and component and fails on any of them.
3. **Works without JavaScript.** `assets/panel.js` only adds copy buttons and a confirm prompt. A page must be fully
   usable without it (copy buttons are `hidden` until the script reveals them).
4. **Keyset paging only.** `nextHref(path, filters, cursor)` builds the `after` link with `URLSearchParams`;
   `DataTable` (or `Pager`) shows it. No offsets, no page numbers, no previous link, no totals.
5. **Never render upstream Mirakl text** (order, product, shop, report text). Shop names the admin API returns from
   `list_shops` are shown as escaped, length-capped data in the picker only.
6. **CSRF on every POST form, nothing changes on GET.** Use `Form` (carries `_csrf`) or `DangerForm`. Links and
   `QueryForm` only navigate.
7. **Dangerous actions** (delete, revoke, erase) use `DangerForm`: a required checkbox that restates the consequence
   (no JavaScript needed) plus a prompt when the script runs. The handler must refuse a POST without `confirm=yes`.
8. **Flash across redirects.** After a POST, answer `303` with `Location: flashLocation(path, code)`; the next GET
   renders `flashFromQuery(url.searchParams.get('flash'))` in `Layout`'s `flash`. Codes map to fixed sentences in
   `FLASH_MESSAGES`, nothing else is ever shown, an unknown code shows nothing. To add a message add it to that map.
9. **One-time secrets** (a new token) are rendered by the POST's own response with `SecretOnce` (never redirected, never
   in a URL or a flash) on a `no-store` page.

## Headers and assets

Serve every panel page with `panelHeaders()` (CSP, `no-store`, `Referrer-Policy: same-origin`, `nosniff`,
`X-Frame-Options: DENY`). The referrer policy is not `no-referrer` on purpose: with it browsers send `Origin: null` on form
posts and the Origin check would refuse every form.

Mount `/assets/*` with `assetResponse(new URL(req.url).pathname)`; `undefined` means 404. The response is
`public, max-age=31536000, immutable` with the right type and `nosniff`.

To change or add an asset: edit `packages/admin-ui/assets/panel.css` or `panel.js` (or add a file to `SOURCES` in
`scripts/gen-admin-assets.ts` and to `ASSETS` in `src/assets.ts`), then run `pnpm ui:assets`. `pnpm lint` and a scripts test
fail when `src/assets.generated.ts` is stale.

## Adding a screen

1. Write the page as a function returning a `<Layout title user current flash>` with a `<PageHeader title>` and the
   components above, in a new `src/screens/<name>.tsx` (first line `// SPDX-License-Identifier: Apache-2.0`, second
   `/** @jsxImportSource hono/jsx */`). Export a function that returns a string with `renderPage(...)`.
2. Add its link to `NAV_ITEMS` in `src/components.tsx` with the least role that sees it.
3. Export it from `src/index.ts`, and add it to the render-everything test with hostile strings in every data field.
4. In `packages/http-app/src/panel/`, add the route: check the role, call the shared operation, answer
   `htmlResponse` with `panelHeaders()` (or a `303` to `flashLocation`).
