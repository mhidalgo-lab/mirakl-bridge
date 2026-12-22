---
id: P8-07
title: Self-monitoring with OpenTelemetry
status: done
priority: low
depends: [P2-18]
adr: [0029]
---

## Scope

Opt-in OTLP traces, metrics and logs: per-tool spans, Mirakl request counts, budget use, errors; recipes for alerts and a dashboard.

## Acceptance

- [x] Off by default; no upstream text or secrets in telemetry

## Notes

Built as ADR-0029; guide: `docs/guide/observability.md`. Not verified: the export against a real collector or back end,
the dashboard and alert queries against real Prometheus data, and the Worker's CPU cost on a deployed Free plan.
