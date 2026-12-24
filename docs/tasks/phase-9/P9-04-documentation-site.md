---
id: P9-04
title: Documentation site
status: done
priority: medium
depends: [P8-12]
adr: []
---

## Scope

`site/`: versioned docs, a page per tool and command, link check, accessibility and performance checks.

## Acceptance

- [x] Built and checked in CI

## Done

2026-12-23, on branch `feat/p9-site`: the site, its workflow and checks. Built and checked in CI on pull request 78 and
published from `main` the same day. A planted contrast failure was caught by axe. Two reviews, their findings fixed with
tests (`site/test/review.test.ts`).

2026-12-24, on branch `feat/p9-site-starlight`, run locally: moved to Astro Starlight and grouped by what the reader
wants to do (`docs/dev/site.md`).

- `pnpm site:build`: 117 HTML files, the copies for section addresses included.
- `pnpm site:check` passed: no broken link or anchor; axe on nine pages and the open search, both themes, desktop and
  phone, no rule switched off; no request to another origin and no policy violation; the budget (largest: 311 kB,
  566 kB of images, 15 requests other than for images).
- `pnpm vitest run --project site`: 33 passed. `pnpm lint`, `pnpm typecheck`, `pnpm audit`: passed.
- A frozen install without `site/` succeeds and installs no Astro.
- A review found nothing critical or high; its findings are fixed with tests: live `javascript:` and `data:` links, a
  quoted `<script>` stopping the build, a `.md` file copied in as an image, argument tables on a phone, a directive
  test without the theme's transforms, wide CSS overrides, `diff` markers cut off, and `.mdx` failing to build.
- Screenshots of the landing page, a guide, the tool list, a tool, a command and a decision were looked at, both themes,
  desktop and phone.

## Open

- Not yet run in CI or published.
- External links, report only: links to GitHub and npm that answered 429 or 403 were not confirmed.
- The addresses without `.html` rest on how GitHub Pages serves files; check them after the first publication.
- Not checked with a screen reader, nor in Firefox or Safari.
