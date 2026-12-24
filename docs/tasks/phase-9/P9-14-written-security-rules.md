---
id: P9-14
title: Written security rules
status: done
priority: medium
depends: [P9-05, P9-06]
adr: []
---

## Scope

Open rows of `docs/security/asvs-l2.md`: V2.1.2, V11.1.1, V14.1.2, V14.2.4, V15.1.1, V15.2.1.

## Risk

The controls exist but no document says what they must be, so nothing shows when one is missing or late: no time frame
to fix a vulnerable dependency, no key lifecycle, no protection levels for data, no list of cross-field rules.

## Proposed change

- Remediation time frames by severity for dependencies and the base image (in `SECURITY.md` or a page it links). This
  is a promise to users: the maintainer chooses the numbers.
- Key lifecycle for the master key, data keys, tokens and the other secrets: creation, storage, rotation period,
  revocation, destruction (`docs/security/cryptography.md`).
- Protection levels and their requirements in `docs/security/data-protection.md`.
- List of the combined-input rules of tools and the admin API.
- Reference for the admin HTTP API (endpoints, roles, fields). It also closes the OpenSSF criterion
  `documentation_interface` (`docs/security/openssf-best-practices.md`).

## Acceptance

- [x] The documents exist and the rows are updated

## Done

- Time limits (owner decision 12): `SECURITY.md`; checked weekly by `scripts/check-advisories.ts`
  (`scripts/test/advisories.test.ts`) in `.github/workflows/security.yml`, on `main` and the latest release.
- Key lifecycle: `docs/security/cryptography.md`, section 14.
- Protection levels and findings F1 to F4: `docs/security/data-protection.md`, section 10.
- Combined-input rules: `docs/reference/input-rules.md` (`packages/http-app/test/input-rules.test.ts`).
- Admin API reference: `docs/reference/admin-api.md` (`packages/http-app/test/admin-api-docs.test.ts`).
- F2 closed, F1 and F4 narrowed: an ended write keeps no text and erasure removes a person's writes
  (`packages/storage/test/pending-writes-contract.ts`, on SQLite and D1); loose database file modes are warned about
  (`packages/storage-sqlite/test/driver.test.ts`, `apps/cli/test/serve.test.ts`).
- A reversed date range is refused before any request (`packages/core/test/date-ranges.test.ts`).

## Open

- F1 (not sealed while a write can still be sent), F3 (P9-10) and F4 (warned, not enforced) of `data-protection.md`;
  V14.2.4 stays partly met.
- The weekly check has not run on GitHub yet. Medium and low findings in the base image have no scan.

