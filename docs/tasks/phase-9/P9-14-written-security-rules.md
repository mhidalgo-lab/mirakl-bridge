---
id: P9-14
title: Written security rules
status: todo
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

- [ ] The documents exist and the rows are updated
