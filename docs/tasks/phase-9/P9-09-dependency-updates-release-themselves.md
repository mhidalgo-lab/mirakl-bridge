---
id: P9-09
title: Dependency updates release themselves
status: done
priority: medium
depends: [P1-05]
adr: []
---

## Scope

Renovate pull requests carry no changeset, so after they merge the release `plan` stays in mode `none` and no version
PR opens: runtime dependency updates and a new Docker base image wait on `main` until someone writes a changeset by
hand. Renovate cannot add the changeset itself (the hosted app does not run `postUpgradeTasks` commands), and a workflow
that pushed one onto Renovate's branches would not start the required checks (pushes made with `GITHUB_TOKEN` start no
workflows) and would make Renovate stop updating the branch. So the release workflow detects the changes itself.

## Acceptance

- [x] When the version is released (npm, GitHub Release, MCP Registry), `plan` compares the third-party `dependencies`
  of `apps/cli` and of the workspace packages it bundles, and the Docker runtime image, with tag `v<version>` (contents
  API, existing read-only token) and answers mode `version` with a notice when they differ
- [x] The `version` job writes `.changeset/dependency-updates.md` (`mirakl-bridge` patch) before `pnpm version-packages`
  consumes it; the file never lands on `main`
- [x] Dev tooling, `apps/worker`, `e2e/` and the build stage's image do not count; names, specifiers and image
  references are checked against strict patterns before they reach the release notes
- [x] Nothing publishes on its own: the version PR still has to be merged and the release approved

## Done

`scripts/release.ts` (`shippedDirs`, `shippedDependencies`, `runtimeImage`, `dependencyChanges`,
`dependencyChangesetText`, `changesSinceRelease`, command `dependency-changeset`; the script now runs its commands only
when executed, so tests import it), `.github/workflows/release.yml` (plan step with pipefail, new step in the `version`
job), `docs/dev/releasing.md`, `.changeset/README.md`, threat model T25. Tests: `scripts/test/release.test.ts`. A dry
run against tag `v0.5.0` finds nothing to release (no update merged since), and with hono, jose and the runtime image
bumped locally lists exactly those three.

Since the move to the shared release workflow, this logic and its tests live in
[mhidalgo-lab/bridge-release](https://github.com/mhidalgo-lab/bridge-release) (`scripts/release.ts`), with the same
behaviour.
