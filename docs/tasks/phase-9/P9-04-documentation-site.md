---
id: P9-04
title: Documentation site
status: doing
priority: medium
depends: [P8-12]
adr: []
---

## Scope

`site/`: versioned docs, a page per tool and command, link check, accessibility and performance checks.

## Acceptance

- [ ] Built and checked in CI

## Done

2026-12-23, on branch `feat/p9-site`, run locally:

- `site/` (VitePress 2.0.0-alpha.21), `.github/workflows/site.yml`, `docs/dev/site.md`.
- `pnpm site:build`: the pages of `docs/`, one per tool in the registry, one per command of the CLI help.
- `pnpm site:check` passed: 101 pages with no broken link or anchor; axe on nine pages in both themes at desktop and
  phone width; no request to another origin and no policy violation; the byte and request budget.
- External links, report only: 23 checked, two answered 403 (both on www.npmjs.com).
- Screenshots of the landing page, a guide, a tool, a write tool and a command page were looked at, both themes, both
  widths.
- A frozen install without `site/` (what the image build sees) succeeds and installs no VitePress.

## Open

- "Built and checked in CI": the workflow has not run yet. It needs a push.
- Publishing: GitHub Pages has to be set to "GitHub Actions" in the repository settings.
- The search dialog of VitePress fails two axe rules, skipped for the dialog only (docs/dev/site.md).
- The generator is a pre-release; move to 2.0.0 when it is out.
- Command pages do not mark what is newer than the release.
- Not checked with a screen reader, nor in Firefox or Safari.
