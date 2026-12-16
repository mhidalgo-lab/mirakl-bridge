---
id: P3-12
title: Phase 3 review and staging verification
status: doing
priority: high
depends: [P3-01, P3-02, P3-03, P3-04, P3-05, P3-06, P3-07, P3-08, P3-09]
adr: []
---

## Scope

Review, threat-model section for the Worker, read-only checks from a staging Worker.

## Acceptance

- [x] Code review and security audit of every Phase 3 branch; findings fixed
- [x] Threat-model section for the Worker (T27 to T34)
- [x] `pnpm cf:setup` run end to end against a real Cloudflare account
- [x] Findings filed as tasks
- [ ] Read-only checks from a staging Worker against a real test instance (people with access, as P2-18)
- [x] Release 0.4.0 (the Phase 3 minor; the roadmap's "v0.3" predates the 0.3.0 release of Phase 2): npm, GitHub Release `v0.4.0`, MCP Registry, and image `ghcr.io/mhidalgo-lab/mirakl-bridge:0.4.0`

## Done

**Reviews.** Each themed pull request had an independent code review and a security audit, and every finding was fixed
before merge:
- #21 (foundation): 6 medium or low.
- #22 (limits): 2 medium, 3 low.
- #24 (operations): 2 medium, 4 low, 2 nits, and one CodeQL alert (a check-then-read race in `admin import-sql`).
Each pull request description lists its findings.

**Threat model.** `docs/THREAT_MODEL.md`, section "Cloudflare Worker" (T27 to T34): the account as host, client
address, first-owner link, master key and setup, rotation, migration file, platform limits and per-isolate state.

**`cf:setup` on a real account** (Free plan, December 2026). The run used a throwaway Worker and database, both deleted
afterwards.
- The first run found the account had no Cron Trigger left: the Free plan allows 5 per account, all taken by other
  Workers. Wrangler's output cut the reason off. Two fixes:
  - the Worker now uses **one** trigger, and the daily purge runs in the 03:00 UTC slot of the ten-minute rotation
    trigger (ADR-0021 amended, L-221);
  - setup now names the problem and the remedy.
- With the trigger list emptied locally, the rest ran as designed:
  - database creation;
  - the two-step deploy that learns the `workers.dev` address;
  - the key file at 0600, and the secret stored through stdin;
  - the first-owner link: page headers checked, a wrong code and a replay both refused with the same 401, the right code
    giving the owner and an admin token, and the admin API answering with it;
  - a second run that changed nothing.
- A message wrongly called a key file outside the repository "git-ignored"; fixed.

**Measurements.** P3-09 and P3-13 for CPU, P3-11 for the exact limiter, and the guide for costs and placement.

**Filed:**
- P3-14, further CPU reduction.
- The live checks above stay open here, for people with access to a test instance.

