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
3. The MCP Registry needs no setup: `registry` signs in with GitHub OIDC, which grants the `io.github.mhidalgo-lab/*`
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
node scripts/release.ts plan
pnpm build && pnpm check:package && pnpm smoke:stdio
```
