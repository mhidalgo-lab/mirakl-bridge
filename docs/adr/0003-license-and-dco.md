# ADR-0003: License and DCO

- Status: accepted
- Date: 2026-12-11

## Decision

Apache-2.0 with a NOTICE file and SPDX headers on every source file (`scripts/check-spdx.ts`). Contributions are
signed off under the Developer Certificate of Origin 1.1; no CLA.

## Consequences

Permissive use, including commercial, with a patent grant. CI checks the sign-off trailer.
