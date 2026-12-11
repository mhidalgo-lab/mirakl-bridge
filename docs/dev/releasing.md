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
4. Rerun the workflow: the version is now on npm, so it creates the GitHub Release, and `registry` publishes
   `server.json` to the MCP Registry, signed in with GitHub OIDC.

## One-time setup

- npm: create the package, configure trusted publishing for this repository and `release.yml`, require 2FA.
- GitHub: environment `release` (required reviewers), then the variable `MB_RELEASE_ENABLED=true`. The `live`
  environment (variable `MB_LIVE_URL`, secret `MB_LIVE_API_KEY`) waits for a dedicated test instance that may be
  used for an open-source project; never a client's instance (pending decision 1).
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
node scripts/release.ts plan
pnpm build && pnpm check:package && pnpm smoke:stdio
```
