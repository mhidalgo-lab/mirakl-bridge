---
id: P3-08
title: Scheduled jobs: audit purge and key rotation on D1
status: todo
priority: medium
depends: [P3-02]
adr: []
---

## Scope

Cron triggers for retention purge and batched master-key rotation within Free-plan batch sizes.

## Acceptance

- [ ] Resumable; unreadable rows reported, not skipped silently
