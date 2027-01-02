# Releasing

Releases run in the workflow the bridge servers share,
[mhidalgo-lab/bridge-release](https://github.com/mhidalgo-lab/bridge-release) (called from `.github/workflows/release.yml`,
pinned by commit; Renovate updates the pin). Nothing is published until the repository variable `MB_RELEASE_ENABLED` is
`true`.

## Flow

Changes that users would notice carry a changeset (`pnpm changeset`). Then a release takes three actions:

1. **Merge the version PR** (`chore(release): version packages`). It opens by itself while changesets wait on `main`.
   First check that CI is green on the newest commit of `main`: macOS runs there and not on pull requests.
2. **Approve the `release` environment** on the *Release* run that the merge started. By then the package and the image
   are built, tested and scanned.
3. **Approve the staged version on npmjs.com** with 2FA. The run waits for it, up to an hour.

The same run then creates the GitHub Release, publishes the Docker image (`X.Y.Z`, `X.Y` and `latest`; amd64 and arm64;
signed, with SBOM and provenance) and lists the version in the MCP Registry. **Verify every channel** fails the run
unless npm, the GitHub Release, the image and the MCP Registry all have the version. There is no second run and no
separate Docker step.

If a run is red, *Re-run failed jobs*, or run *Release* again on `main` (`gh workflow run release.yml`). Both are safe:
what is already published is skipped. The
[shared README](https://github.com/mhidalgo-lab/bridge-release#when-a-run-is-red) lists the cases.

**Dependency updates release themselves.** Renovate pull requests carry no changeset. Once a version is released
everywhere, the workflow compares what the package ships with its tag: the third-party `dependencies` of `apps/cli` and
of the workspace packages bundled into it, and the Docker runtime image (the last `FROM` of `docker/Dockerfile`). On a
difference it opens the version PR with a patch that lists the changes. Dev tooling, `apps/worker`, `e2e/`, the build
stage's image and transitive-only updates do not count: write a changeset by hand for one that matters.

## Backports

**Not available yet.** The pinned shared workflow (v0.1.0) releases from `main` only, and it must not run on another
branch: it would stage the version under the npm tag `latest`. This section describes the process of the shared
workflow's branch `feat/backports` (commit `2658dc8`), and applies once a tagged version with it is pinned here. From
1.0.0 it is how the previous major gets security fixes ([support policy](../reference/support.md)).

A fix for an older minor ships from a `release/x.y` branch with the same three actions:

1. Create `release/x.y` from the newest `vX.Y.*` tag and protect it like `main`.
2. Bring the release files up to date with `main` in a pull request to that branch: `.github/workflows/release.yml`
   and `docker.yml` (with the new pin), `ci.yml` and `security.yml` (an old tag's copies run on pushes to `main`
   only: they need the `release/*` trigger), and `scripts/release.ts`. A tag older than 0.8.1 also lacks the
   `release:check` script in `package.json` and the `--platform=$BUILDPLATFORM` build stage in `docker/Dockerfile`,
   and still has `scripts/test/release.test.ts`, which tests the old script and must go.
3. Cherry-pick the fix (`git cherry-pick -x -s <commit>`) with a patch changeset, and open a pull request to
   `release/x.y`.
4. Merge the version PR that opens for that branch, approve the `release` environment, and approve the staged version
   on npmjs.com.

The branch releases `x.y.*` only, and a backport never becomes the default:

- npm dist-tag `release-x.y`, never `latest`;
- the GitHub Release is not marked latest;
- image tags `X.Y.Z` and `X.Y`, never `latest`;
- not listed in the MCP Registry.

Add the changelog entry to `main` too: the branch's `CHANGELOG.md` does not flow back.

## What this repository provides

- `pnpm version-packages`: `changeset version`, then `node scripts/release.ts sync-version`, which writes the version into
  `packages/core/src/version.ts`, `server.json`, both `plugin.json` files, `mcp.json`, and the plugin's `.mcp.json` and
  `launch.mjs`. `pnpm lint` checks
  them, and that the description in `server.json` stays within the 100 characters the MCP Registry accepts.
- `pnpm release:check`: what must pass before the package is packed.
- `pnpm smoke:docker --image <tag>`: the test of the built image.
- `docker/Dockerfile`: the build stage runs on the builder's platform and the last stage only copies files, so arm64
  needs no emulation.

Pull requests build the package and the image with the same shared build (`docker.yml`) and report the vulnerability
scan. The weekly run, and a release, fail on a fixable HIGH or CRITICAL one: update the base image digest first.

## Settings

1. npm (package `mirakl-bridge`, **Settings**):
   - **Trusted publisher**, GitHub Actions: `mhidalgo-lab`, `mirakl-bridge`, workflow filename `release.yml` (the calling
     workflow, not the shared one), environment `release`; staged publishing only.
   - **Publishing access**: require two-factor authentication and disallow tokens.
2. GitHub: environment `release` with a required reviewer, limited to `main` (add `release/*` when backports are
   available); the variable `MB_RELEASE_ENABLED=true`.
3. The GHCR package is public, linked to this repository, with Actions write access from it.
4. The MCP Registry needs no setup: GitHub OIDC grants the `io.github.mhidalgo-lab/*` namespace.

The `live` environment (variable `MB_LIVE_URL`, secret `MB_LIVE_API_KEY`) waits for a test instance that may be used
for an open-source project; never a client's instance (ADR-0015).

Before releasing, review merged contributions for private terms. CI runs the private denylist only once the
`MB_DENYLIST` secret exists (ADR-0014).

To check a published release as a user would: [verify a release](../guide/verify-release.md).

## Checks you can run locally

```sh
pnpm release:check
pnpm smoke:docker          # builds docker/Dockerfile and tests it (skips with a message when Docker is missing)
```

The base images in `docker/Dockerfile` are pinned by digest (Renovate proposes new digests). To update one by hand,
read the digest with `docker buildx imagetools inspect <image>:<tag>`, change the `FROM` line and its comment, and run
`pnpm smoke:docker`.
