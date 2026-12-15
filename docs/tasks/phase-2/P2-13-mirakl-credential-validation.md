---
id: P2-13
title: Mirakl credential validation
status: done
priority: medium
depends: [P2-03, P2-04]
adr: [0006]
---

## Scope

On save, probe the credential with a cheap read: does it authenticate, does its kind match the declared role (operator vs shop), which shop does a shop key belong to.

## Acceptance

- [x] Validation result stored with the sealed credential it checked
  - core: `probeCredential(ctx, conn)` (at most 2 reads, `PROBE_COST`). Admin API: `POST /credentials` and `PUT /credentials/:id/secret` probe before storing and store the result with the sealed secret; `POST /credentials/:id/validate` re-probes and stores it (audited). `ok` and `unknown` are stored; `failed` is refused. A shop key's own shop is in `validation.shopId`; the record's `shopId` is only what the admin chose.
- [x] A role mismatch is refused with a hint
  - 422 `MB_ROLE_UNSUPPORTED` ("this key is a shop key; create it with role seller" and the reverse); nothing is stored.
