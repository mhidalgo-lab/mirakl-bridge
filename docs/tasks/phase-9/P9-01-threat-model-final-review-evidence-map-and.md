---
id: P9-01
title: Threat model final review, evidence map and fuzzing
status: done
priority: high
depends: [P8-12]
adr: []
---

## Scope

Every threat mapped to a control and a test; property-based fuzzing of argument validation and URL building.

## Acceptance

- [x] Evidence map in `docs/security/`

## Done

- `docs/security/evidence-map.md`: T1 to T81, each with control, tests and status. `scripts/check-evidence-map.ts`
  runs in `pnpm lint` and fails on a missing row or a cited file, symbol or test name that does not exist.
- `docs/THREAT_MODEL.md` reviewed against 0.8.1: scope table, stale statements of T3, T8, T13, T14, T25 and T46
  corrected, T1, T48 and T51 updated, T77 (hostile link in a write), T78 (test switches), T79 (invisible Unicode), T80 (an agent going around
  the server) and T81 (exfiltration through the client) added.
- Fuzzing with fast-check 4.11.0 (`docs/dev/testing.md`), and `scripts/test/outbound.test.ts`, which the code
  referred to and which did not exist.
- Defects found and fixed, each with a regression test: the tracking page address was shortened in the write
  approval; marker look-alikes passed the envelope; OAuth secrets were not redacted from free text; a hexadecimal
  IPv4 host passed as a client id; `buildUrl` threw a `TypeError` for keys such as `constructor`.

- After two independent reviews: marker look-alikes with combining marks, hidden characters in approvals and read
  text, the tracking address rules and `MB_WRITE_CARRIER_DOMAINS` (ADR-0036), the order line quantity in previews,
  percent-encoded tokens, entity names of `Object`, and weak fuzz properties and checker rules.

## Open

- Threats marked "tested in part" or "accepted risk" in the evidence map, with the reason in its note.
- Evidence rows without a removal check rest on reading the code and the test.
- A marker written with letters of another script is not rewritten (T1 residual).
