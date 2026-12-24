# Contributing

Thanks for helping. Read [AGENTS.md](AGENTS.md) first: its hard rules apply to every change.

## Bugs and feature requests

Open a [GitHub issue](https://github.com/mhidalgo-lab/mirakl-bridge/issues). For a bug, give the version, how you run
the server and the steps to reproduce it. Never paste a key, a token or marketplace data. Vulnerabilities go to
[SECURITY.md](SECURITY.md) instead, not to an issue.

## Setup

Node 24 or newer and pnpm (the version in `package.json` `packageManager`; `corepack enable` picks it up).

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

No Mirakl account is needed: tests run against `FakeMirakl`, an in-memory fake of an invented marketplace.
If you have a test instance you may read, see `docs/dev/testing.md` for the live suite.

## Pull requests

- One topic per pull request, with tests. New tools follow `docs/dev/tool-conventions.md` and need behaviour tests,
  a hostile-text case and router eval cases.
- Conventional Commit titles (`feat:`, `fix:`, `docs:` …).
- Add a changeset (`pnpm changeset`) for anything users of the npm package would notice.
- Regenerate generated files when you change their source: `pnpm docs:tools`, `node scripts/release.ts sync-version`.

## Developer Certificate of Origin

Every commit must be signed off (`git commit -s`), certifying the [Developer Certificate of Origin
1.1](https://developercertificate.org/): you wrote the change or have the right to submit it under the project's
license. CI checks for the `Signed-off-by` trailer.

## No third-party material

This is an open-source project. Do not add names, identifiers, shop names, instance URLs, attribute codes, order
data, screenshots or documents from any employer, client, marketplace or private project, even as examples. Use the
invented marketplace in the test harness ("Harbor Lane Market" and its shops). If you maintain private term lists, put them in `.denylist.local` (gitignored, one term per line):
the pre-commit hook and `pnpm lint` refuse files that contain them. CI does not have these lists, so maintainers
also review pull requests for private references.

## Code of conduct

[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
