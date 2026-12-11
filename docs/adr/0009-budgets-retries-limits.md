# ADR-0009: Budgets, retries and limits

- Status: accepted
- Date: 2026-12-11

## Decision

- Per-call request budget (`MB_CALL_BUDGET`, default 20, hard maximum 100); every attempt and token exchange spends
  it; tools whose declared cost exceeds it are hidden.
- Retries only for 429, 502, 503, 504 and network errors, at most 3 attempts with full-jitter backoff; `Retry-After`
  honoured up to 10 s.
- Per-credential concurrency (`MB_CONCURRENCY`, default 3, maximum 25) to stay under Mirakl's call-frequency limits.
- Request timeout, response byte cap, page sizes (≤ 100, Mirakl's own maximum) and output caps, all named by unit.

## Consequences

A model cannot make one call fan out unboundedly; long waits are reported instead of hidden.
