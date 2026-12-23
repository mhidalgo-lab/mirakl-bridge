# Documentation site

`site/` builds the static site published at <https://mhidalgo-lab.github.io/mirakl-bridge/>. It is a private
workspace package: not part of `pnpm build`, the npm package or the Docker image (`.dockerignore`).

## Commands

```sh
pnpm site:build     # builds the CLI, writes the content, builds into site/dist
pnpm site:check     # links, anchors, accessibility, requests and weight (needs Chromium: pnpm exec playwright install chromium)
pnpm --filter @mirakl-bridge/site run preview          # serves site/dist at http://127.0.0.1:4173/mirakl-bridge/
pnpm --filter @mirakl-bridge/site run links:external   # reports external links that do not answer; never fails
pnpm vitest run --project site                         # the generator's own tests
```

## Where the pages come from

| Pages | Source |
|---|---|
| Guides, reference, security, decisions, project | The files in `docs/`. They stay written for GitHub; the text is not copied into `site/`. |
| One per tool | The tool registry, rendered by `scripts/tool-render.ts`, which also writes `docs/reference/tools.md`. |
| One per command | What the built CLI prints for `help` and for each command's own help. |
| Landing page | `site/pages/index.md`, with the "Quick start" section of `README.md`. |

`site/src/content.ts` writes them into `site/.build/content` (gitignored).

- A new `.md` file in `docs/guide`, `docs/reference`, `docs/security`, `docs/adr` or `docs/` itself appears in the
  navigation by itself. A new folder stops the build until it is listed in `site/src/nav.ts`.
- `docs/tasks`, `docs/pending-decisions`, `docs/dev` and `docs/LESSONS-LEARNED.md` are left out.
- A relative link to a page stays a link to the page. A link to anything else in the repository becomes a GitHub link.
  A link to a file that is not there fails the build.
- Headings get the anchors GitHub gives them, so one anchor works in both places.
- Raw HTML is off and every page is `v-pre`: a tool description or a document is shown as written, never parsed.
  HTML comments are removed, except inside code.
- A page of `docs/` may not start with `---`: front matter can add scripts, so the build refuses it.
- VitePress's `@include` comment and `<<<` snippet import are off. Such text is shown as text and reads no file.
- Titles are escaped where the theme writes them as HTML (the sidebar and the previous and next links).

## Versions

The site is built from `main` and documents the version in `packages/core/src/version.ts`. The release is the tag
`v<version>`; until the release run has created it, the commit that set the version stands in. The build needs the
whole git history (`fetch-depth: 0`) and fails on a shallow clone. A page says that it may be newer than the release:

| Pages | When |
|---|---|
| Pages of `docs/` | The file differs from the release. |
| Tool pages | The tool is not in the released `docs/reference/tools.md`, or its row or section differs. |
| Command pages | `apps/cli/src` or `packages/*/src` differ (all command pages at once: the release's help is not rebuilt). |

The landing page and the generated indexes are not marked.

### When 2.0 exists

Only the current major is built today. To keep 1.x readable after 2.0:

1. Keep a `v1` branch. Its site is built with `BASE` in `site/src/paths.ts` set to `/mirakl-bridge/v1/`.
2. The `build` job of `.github/workflows/site.yml` on `main` also checks out that branch, builds it, and copies its
   `site/dist` into `site/dist/v1` before the upload. Pages publishes one artifact, so both must be in it.
3. Add a "1.x" entry to the navigation of the new major.

## Checks

- **Links** (fail): every internal link, asset and anchor of the built pages, and every GitHub link into this
  repository, with its heading or line anchor. External links are only reported, on `main`, because they are flaky.
- **Loaded from elsewhere** (fail): an image, script, stylesheet or other resource from another origin, on any page.
- **Accessibility** (fail): axe, WCAG 2.0 to 2.2 A and AA, on one page of each kind, light and dark, desktop and phone,
  and on the open search. An automated scan does not prove conformance.
- **Privacy and policy** (fail): no request to another origin, no console error or warning, no policy violation.
- **Budget** (fail): per page on first load, at most 500 kB without images, 800 kB of images and 16 requests
  (`site/src/browser.ts`). Sizes and counts, not timings, so the result is the same on every machine.

## Security

GitHub Pages sends no headers of ours, so `site/src/csp.ts` puts a `Content-Security-Policy` meta element in every
page: nothing from another origin, and inline scripts only by hash. Styles allow `'unsafe-inline'` because the code
highlighter and the theme write style attributes. A meta policy cannot forbid framing (`frame-ancestors`).

The build accepts only VitePress's two inline scripts (`check-dark-mode`, `check-mac-os`), by the hashes in
`site/src/csp.ts`. Any other inline script fails it. A new VitePress may change the hashes: read the scripts, then
update them.

On `main` the Pages artifact is uploaded right after the build, before the cached browser runs. `deploy` needs the
whole job, so nothing is published if a check fails.

## Generator

VitePress: local search, no web font (`theme-without-fonts`), no request to third parties, one dependency to pin.
Astro Starlight was the alternative; it needs a much larger tree and WebAssembly for its search (`'wasm-unsafe-eval'`).

The pinned version is `2.0.0-alpha.21`, a pre-release, accepted by the owner (2026-12-23). The reason: the stable 1.6.4 requires Vite 5, which had a
critical and a high advisory in `pnpm audit` on 2026-12-23, and 2.0 uses the Vite this repository already has. Read
the changes before raising it, and move to 2.0.0 when it is out.

Known gap: the search dialog of that version fails two axe rules (`nested-interactive` and
`label-content-name-mismatch`: a result is an option that holds a link). The check skips those two for the dialog
only.
