# ADR-0014: The private-terms check runs in CI when its secret exists

- Status: accepted
- Date: 2026-12-11

## Context

`scripts/check-denylist.ts` refuses files containing private terms (names of clients, employers, private projects).
The terms live outside the repository: `.denylist.local` (gitignored) or the `MB_DENYLIST` environment variable.
Storing them in CI keeps a copy in GitHub; not storing them leaves outside contributions unchecked.

## Decision

- CI passes the repository secret `MB_DENYLIST` to `pnpm lint`. While the secret does not exist the check passes, as
  it does on pull requests from forks, which receive no secrets.
- The secret is created once outside contributions start. Until then the local pre-commit hook covers maintainers,
  and maintainers review outside pull requests for private references.
- The check never prints a matching term, only its position in the list, so CI logs stay clean.

## Consequences

Turning the CI check on is one secret, with no workflow change. Fork pull requests are still checked by hand before
merge.
