---
id: P3-07
title: Cloudflare docs (deploy, limits, costs, custom domain)
status: done
priority: medium
depends: [P3-05]
adr: []
---

## Scope

Deploy guide, what the Free plan allows, cost per thousand tool calls, custom domain and zone security.

## Acceptance

- [x] Numbers come from P3-09, not estimates

## Done

`docs/guide/cloudflare.md` ("Is it for you?" and section 4) gives:
- what one call costs, in requests, D1 queries, rows written and CPU, measured by P3-09 and P3-13;
- Free and Paid allowances from Cloudflare's pricing pages (dated);
- how many calls the Free plan carries, and what a team pays on Paid;
- when `serve` fits better, and the plan recommendation.

The deploy steps, custom domain (`--public-url`), placement and the first owner come from P3-05 (ADR-0021). The limit
presets come from P3-03 (`docs/guide/cloudflare-limits.md`).
