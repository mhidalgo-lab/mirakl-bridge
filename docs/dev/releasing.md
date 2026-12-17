# Releasing

Releases are automated by `.github/workflows/release.yml` and **off** until the repository variable
`MB_RELEASE_ENABLED` is `true`.

## Flow

1. Changes that users would notice carry a changeset (`pnpm changeset`).
2. On `main`, `plan` sees pending changesets and opens a "version packages" PR (`changeset version`, then
   `node scripts/release.ts sync-version`, which writes the version into `packages/core/src/version.ts`,
   `server.json`, both `plugin.json` files and both `.mcp.json` files).
3. Merging that PR makes the version unpublished: `plan` says `publish`. `build` runs every check, packs the CLI and
   records checksums. `publish` (environment `release`, needs approval) verifies the checksums, attests provenance
   and **stages** the tarball on npm with provenance (npm trusted publishing). A maintainer approves it on npmjs.com
   with 2FA.
4. Run the workflow again (**Run workflow** on `main`, or `gh workflow run release.yml`): `plan` sees the version
   on npm but without a GitHub Release or registry listing, so `publish` creates the GitHub Release and `registry`
   publishes `server.json` to the MCP Registry, signed in with GitHub OIDC. Each step skips what already exists, so
   the same command finishes any partly done release.

5. The container image (`docker/Dockerfile`, workflow `docker.yml`) is released after step 4. The GitHub Release is
   created with the workflow token, which cannot start other workflows, so run it by hand once the Release exists:
   `gh workflow run docker.yml --ref main -f version=<x.y.z>`. The `publish` job (environment `release`, needs
   approval, and `MB_RELEASE_ENABLED=true`) checks out tag `v<x.y.z>`, builds the image, runs `pnpm smoke:docker` on it,
   scans it with Trivy and **stops without pushing when the image has a fixable CRITICAL vulnerability** (update the
   base image digest first; an unfixed one does not block), pushes `ghcr.io/<owner>/mirakl-bridge:<x.y.z>` (and `:latest` for a stable version) with SLSA provenance
   (`mode=max`) and an SBOM, signs the digest with cosign (keyless, Sigstore) and verifies the signature and
   attestations. Pull requests and pushes to `main` only build the image and run the smoke test (no push) and report
   the scan; the weekly run fails on fixable HIGH or CRITICAL findings.

**Dependency updates release themselves.** Renovate pull requests carry no changeset. When the current version is on
npm, has its GitHub Release and is in the MCP Registry, `plan` compares what the package ships with the tag
`v<version>`: the third-party `dependencies` of `apps/cli` (installed by npm) and of the workspace packages tsdown bundles
into it (its `workspace:` dependencies, transitively), and the Docker runtime image (the last `FROM` of
`docker/Dockerfile`; the image is only rebuilt for a release). The files at the tag are read through the contents API
with the workflow's read-only token. On a difference it opens the version PR (mode `version`, with a notice naming the
changes), and the `version` job runs `node scripts/release.ts dependency-changeset`, which writes
`.changeset/dependency-updates.md` (a `mirakl-bridge` patch, one line per change, `(bundled)` for code inside the
package) before `pnpm version-packages` consumes it, so the file never lands on `main`. With other pending changesets
it is added to them. Dev tooling, `apps/worker`, `e2e/` and the build stage's image do not count; neither does a change
to a transitive dependency only (lock file maintenance): write a changeset by hand for one that matters. Merging the
version PR and the approvals are still needed, as for any release.

`server.json`'s description must stay within 100 characters, which the MCP Registry enforces;
`release.ts sync-version --check` (part of `pnpm lint`) checks it.

## One-time setup

1. npm (npmjs.com, package `mirakl-bridge`, **Settings**):
   - **Trusted publisher** → GitHub Actions: organization or user `mhidalgo-lab`, repository `mirakl-bridge`,
     workflow filename `release.yml`, environment `release`. Leave the allowed actions at staged publishing only
     (`npm stage publish` is always allowed); direct `npm publish` stays off.
   - **Publishing access**: require two-factor authentication and disallow tokens.
2. GitHub: environment `release` with you as required reviewer, limited to the `main` branch; then the repository
   variable `MB_RELEASE_ENABLED=true`.
3. The image: the repository's **Packages** settings must let Actions write the `mirakl-bridge` package (the first push
   creates it as private: after it, make the package public in **Package settings**, link it to the repository and
   keep **Manage Actions access** at write for this repository). The `release` environment is reused.
4. The MCP Registry needs no setup: `registry` signs in with GitHub OIDC, which grants the `io.github.mhidalgo-lab/*`
   namespace, and the registry checks the npm package's `mcpName`.

The `live` environment (variable `MB_LIVE_URL`, secret `MB_LIVE_API_KEY`) waits for a test instance that may be used
for an open-source project; never a client's instance (ADR-0015).
- Before releasing, review merged contributions for private terms. CI runs the private denylist only once the
  `MB_DENYLIST` secret exists (ADR-0014).

## The placeholder

Version 0.0.1 of `mirakl-bridge` on npm only holds the name: its command prints that the package is not released
and exits with 1. It was published by hand, outside this pipeline. The first real release is 0.1.0, which becomes
`latest`. After it, deprecate the placeholder:

```sh
npm deprecate mirakl-bridge@0.0.1 "Placeholder; use 0.1.0 or later"
```

## Checks you can run locally

```sh
node scripts/release.ts sync-version --check
GITHUB_REPOSITORY=<owner>/mirakl-bridge node scripts/release.ts plan                  # needs gh signed in
GITHUB_REPOSITORY=<owner>/mirakl-bridge node scripts/release.ts dependency-changeset  # writes the changeset if due; delete it after
pnpm build && pnpm check:package && pnpm smoke:stdio
pnpm smoke:docker          # builds docker/Dockerfile and tests it (skips with a message when Docker is missing)
```

The base images in `docker/Dockerfile` are pinned by digest (Renovate proposes new digests). To update one by hand,
read the digest with `docker buildx imagetools inspect <image>:<tag>`, change the `FROM` line and its comment, and run
`pnpm smoke:docker`.
