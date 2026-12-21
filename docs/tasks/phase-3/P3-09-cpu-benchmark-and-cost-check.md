---
id: P3-09
title: CPU benchmark and cost check
status: done
priority: medium
depends: [P3-06]
adr: []
---

## Scope

Per-tool CPU and subrequest bench on a staging Worker; cold-start CPU under the Free-plan budget.

## Acceptance

- [x] Bench in CI catches regressions
- [x] Per-tool CPU and cold start measured on a staging Worker

## Done

Two benches:

- **CI** (`pnpm bench:worker`, a step of the main CI job): every tool of `apps/worker/bench/cases.ts` is called
  against the fake marketplace on the shared app with a metered D1-shaped driver. Upstream requests and D1 queries per
  call must not grow past `apps/worker/bench/baseline.json`; CPU fails only far above it (3× + 3 ms, since shared
  runners are noisy). `BENCH_UPDATE=1` rewrites the baseline; commit it with the reason.
- **Staging** (`MB_BENCH_TOKEN=… node apps/worker/bench/staging.ts`): a bench Worker (`apps/worker/bench/entry.ts`: the real Worker with
  the fake marketplace inside, a seed route guarded by a secret) is deployed to a Cloudflare account. The driver tags
  each call and reads `cpuTime` and `wallTime` from `wrangler tail`. It is run by hand; the config is git-ignored.

Results (ten rounds, December 2026, Free plan account), after P3-13:
- CPU p50 is 11–13 ms for most tools, 17–19 ms for whoami, get_order, get_shop and diagnose_order, and 27–36 ms for the
  reports.
- The cold start was 25 ms CPU.
- Wall time is dominated by D1 round trips, about 170 ms each from a Worker far from the database: a simple call took
  1.9 s.
- Smart Placement stayed at `INSUFFICIENT_INVOCATIONS` under bench traffic and changed nothing.
- An explicit `placement.region` near the database (`aws:us-east-1`) cut a simple call to 0.5 s and the largest
  report from 6.9 s to 1.9 s, with CPU unchanged.
- The exact limiter's figures are in P3-11.

Follow-up: P3-13 (CPU per call).
