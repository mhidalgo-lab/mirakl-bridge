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
| Guides, reference, security, decisions, design | The files in `docs/`. They stay written for GitHub; the text is not copied into `site/`. |
| One per tool | The tool registry, rendered by `scripts/tool-render.ts`, which also writes `docs/reference/tools.md`. |
| One per command | What the built CLI prints for `help` and for each command's own help. |
| Landing page | `site/astro/pages/index.astro`: title, two buttons and four cards. It is the only page with its own text. |

`site/src/content.ts` writes them into `site/astro/content/docs` (gitignored), and the sidebar into
`site/.build/nav.json`.

- The sidebar is grouped by what the reader wants to do (`site/src/nav.ts`). A page listed there has its group and a
  short label; any other goes to the group of its folder, with its title.
- A new `.md` file in `docs/guide`, `docs/reference`, `docs/security`, `docs/adr` or `docs/` itself appears by itself.
  A new folder stops the build until it is added to `FOLDERS` in `site/src/nav.ts`.
- `docs/tasks`, `docs/pending-decisions`, `docs/dev` and `docs/LESSONS-LEARNED.md` are left out.
- A relative link to a page stays a link to the page. A link to anything else in the repository becomes a GitHub link.
  A link to a file that is not there fails the build.
- Headings get the anchors GitHub gives them, the title included, so one anchor works in both places.
- A document or a tool description is data. Raw HTML and directives (`:::note`, `::name`, `:name`) are shown as
  written (`site/src/render.ts`), braces and `import` lines are only text (no page is MDX), and code blocks are shown as
  written, a `diff` block with its `+` and `-`. HTML comments are removed, except inside code.
- A link or image is followed only if it is `http`, `https`, `mailto` or relative. Any other scheme (`javascript:`,
  `data:`) is shown as text.
- An image must be a png, jpg, gif, webp or avif file. Anything else stops the build: a `.md` file would become a page
  with front matter of its own, and an SVG can run script when opened by itself.
- Front matter is written by the generator only. A page of `docs/` may not start with `---`: the build refuses it.

## Addresses

Pages end in `.html`, as before (`build.format: 'file'`); GitHub Pages also answers without the ending. The build
copies each section's index to `<section>/index.html`, so `guide/`, `tools/` and the other section addresses keep
working. `guide/configuration/`, with a slash after a page, never did.

## Versions

The site is built from `main` and documents the version in `packages/core/src/version.ts`. The release is the tag
`v<version>`; until the release run has created it, the commit that set the version stands in. The build needs the
whole git history (`fetch-depth: 0`) and fails on a shallow clone. A page says that it may be newer than the release:

| Pages | When |
|---|---|
| Pages of `docs/` | The file differs from the release. |
| Tool pages | The tool is not in the released `docs/reference/tools.md`, or its row or section differs. |
| Command pages | `apps/cli/src` or `packages/*/src` differ (all command pages at once: the release's help is not rebuilt). |

The landing page and the generated indexes are not marked. Every page carries a banner: the site is built from `main`,
with a link to `docs/` at the release.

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
- **Accessibility** (fail): axe, WCAG 2.0 to 2.2 A and AA, on one page of each kind and on the open search, light and
  dark, desktop and phone. No rule is switched off. An automated scan does not prove conformance.
- **Privacy and policy** (fail): no request to another origin, no console error or warning, no policy violation.
- **Budget** (fail): per page, at most 500 kB without images, 800 kB of images and 16 requests other than for images
  (`site/src/browser.ts`). Images are counted as if the whole page were scrolled, and the search script, which loads
  when the browser is idle, is waited for. The largest measured on 2026-12-24: 311 kB, 566 kB of images (admin panel
  guide) and 15 requests. Sizes and counts, not timings, so the result is the same on every machine.

## Security

GitHub Pages sends no headers of ours, so `site/src/csp.ts` puts a `Content-Security-Policy` meta element in every
page: nothing from another origin, and inline scripts only by hash. A meta policy cannot forbid framing
(`frame-ancestors`).

- `script-src` has `'wasm-unsafe-eval'`, accepted by the owner: the search (Pagefind) is WebAssembly. It allows
  compiling WebAssembly. `'unsafe-eval'` and `'unsafe-inline'` are not allowed for scripts.
- Styles allow `'unsafe-inline'` because the code highlighter and the theme write style attributes.
- The build accepts only Starlight's five inline scripts (theme, theme menu, search shortcut, two for the sidebar), by
  the hashes in `site/src/csp.ts`. Any other inline script fails it. The build and the link check read pages with an
  HTML parser (`parse5`), so a script quoted in an attribute or in code is only text. A new Starlight may change the hashes: read the
  scripts, then update them.
- Starlight writes the title element as HTML, so `site/astro/components/Head.astro` replaces it: a heading with
  `</title>` in it stays text.
- Astro's telemetry is switched off by the build (`ASTRO_TELEMETRY_DISABLED`).

On `main` the Pages artifact is uploaded right after the build, before the cached browser runs. `deploy` needs the
whole job, so nothing is published if a check fails.

## Generator

Astro with Starlight, its stock theme: system fonts, search by Pagefind, built as static files. It replaced the first
generator on 2026-12-24 (the owner's choice of look and organisation). All versions are exact pins in
`site/package.json`. Images are copied as they are (`passthroughImageService`): no image toolchain is loaded. `sharp`,
an optional dependency of Astro, is in the lockfile because the Worker's tooling already depends on it.

`pnpm-workspace.yaml` overrides three transitive packages of this tree:

| Override | Why |
|---|---|
| `@astrojs/mdx` 8.1.6 | Starlight 0.43 asks for `@astrojs/markdown-satteri` 0.4; later `mdx` asks for 0.5 and the install fails. |
| `svgo>css-select` 7.0.0, `svgo>css-what` 8.1.0 | Astro's `svgo` asks for majors with advisories (high) and no patch there. |

Drop each when the release that makes it unnecessary is out.

What of the theme is changed; the rest is stock:

- The search button is named as it reads (`site/src/theme-fixes.ts`, after the build): axe reported its name.
- Tables can be focused, to scroll them with the keyboard on a narrow screen. A table whose first header is
  `Argument` is stacked below 50rem instead, with the table roles written out.
- Code blocks have no line markers (`textMarkers: false`), which would cut the `+` and `-` off a `diff` block.

## Known gaps

- `pnpm typecheck` does not check the `.astro` files; the build does not type-check either. The tool for it,
  `@astrojs/check` (0.9.12), accepts TypeScript 5 and 6 and the repository uses 7. Add it to the `typecheck` script of
  `site/` when it accepts 7.
- The build prints two warnings: a deprecated Vite option of Astro, and no sitemap (no `site` address is set, so
  pages have no canonical link).
- On a phone a wide table other than one of arguments scrolls sideways.
- Command pages are marked all at once when the code behind the command line changed.
- Not checked with a screen reader, nor in Firefox or Safari.
