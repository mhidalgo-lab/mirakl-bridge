# ADR-0015: Verifying API facts on an instance we may read but must not publish from

- Status: accepted
- Date: 2026-12-11

## Context

API facts marked to-verify in `docs/RESEARCH.md` need a real instance. The instance available to the maintainers is
a client's staging instance: it may be read to verify how the API behaves, but none of its data, names, codes or
address may reach this repository, its issues, its CI or its logs.

## Decision

- Verification runs **locally only**, with `MB_LIVE_*` variables in the maintainer's shell, through
  `pnpm spike:instance` (`spikes/instance/run.ts`) and, when useful, `pnpm test:live`.
- The spike reports only shape facts: HTTP statuses, content types, names of rate-limit headers, and whether fields
  from a fixed list are present (counts). It never prints or stores values, ids, codes or the instance address. Its
  results stay in `spikes/instance/results/` (gitignored).
- Conclusions are written into `RESEARCH.md` in our own words, as platform behaviour, without naming the instance or
  its owner. Fixtures stay invented.
- A client instance is never configured in the GitHub `live` environment or any CI secret. The instance host and the
  client's names go into `.denylist.local`.

## Consequences

Facts can be verified now, without waiting for a sandbox. The CI live suite stays off until an instance that may be
used publicly exists.
