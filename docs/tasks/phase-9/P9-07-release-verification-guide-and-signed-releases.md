---
id: P9-07
title: Release verification guide and signed releases
status: doing
priority: medium
depends: [P9-05]
adr: []
---

## Scope

How to verify npm provenance, image signatures and release attestations; backport release branches.

## Acceptance

- [ ] Dry run of a backport

## Done

- [Verify a release](../../guide/verify-release.md). Every code block was run on 2026-12-23 against 0.8.1 and 0.8.0
  (npm, GitHub Release assets, image signature and attestations, MCP Registry); all exited 0. `cosign` ran from its
  official image with `--network host` (this machine's Docker network MTU is larger than the host's link). Older
  versions: checksums, tarball attestation, npm provenance and Registry entry checked for 0.1.0 to 0.7.0; image
  signatures for 0.3.0 to 0.5.0.
- After review, the commands also pin `refs/heads/main` and the source commit. Re-run for 0.8.1 and 0.8.0 the same day:
  all passed with the tag commit, and the pinned ones failed with a wrong digest.
- Self-hosting guide: no `gh attestation verify` for images up to 0.8.0; 0.1.0 and 0.2.0 have no image either.
- Backport process in [releasing](../../dev/releasing.md#backports), marked not available yet.
- `ci.yml`, `security.yml` and `docker.yml` also run on pushes to `release/*`. They publish nothing.
- Local dry run of a backport (temporary branch from `v0.7.0`, deleted afterwards), 2026-12-23:
  - `git cherry-pick -x -s 1666d75` (a later fix with its changeset) applied cleanly.
  - `pnpm version-packages` gave 0.7.1 in every file that repeats the version, with its changelog entry.
  - `pnpm release:check` did not exist at `v0.7.0`. It was added with the release files listed in the guide.
  - `release:check` then passed lint and typecheck, and 2991 of 2992 tests. The failure
    (`apps/worker/test/two-isolates.test.ts`, a 60 s pacing window) took 66 s on a loaded machine and passed alone
    (5 of 5). `build`, `smoke:stdio` and `check:package`, run after it, passed.
  - The `plan` command of the shared script at `2658dc8`, run read-only: on `release/0.7`, `mode=publish`,
    `npm-tag=release-0.7`, `backport=true`; on `release/0.8` it refuses 0.7.1. `image-tags`: `0.7.1` and `0.7`.

## Open

The acceptance box stays open: the release workflow itself was not run on a release branch.

To finish, once bridge-release has a tagged version with backports:

1. `.github/workflows/release.yml`: move the pin to that version and set
   `branches: [main, 'release/*'] # release/*: backports`. Do not add the branch before the pin moves.
2. `.github/workflows/docker.yml`: move the `build.yml` pin to the same commit.
3. Owner: add `release/*` to the deployment branches of the `release` environment, and protect `release/*`. On
   2026-12-23 `main` has no branch protection and the repository has no ruleset.
4. Run a backport through the real workflow, then tick the box.
5. Once a release has the tarball SBOM attestation (added by the same shared change), add its command to the guide.
