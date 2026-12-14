---
id: P3-10
title: Self-hosted to Worker migration
status: todo
priority: low
depends: [P3-02, P3-05]
adr: []
---

## Scope

Export from SQLite (or a Docker volume) and import into D1 with re-wrapped secrets.

## Acceptance

- [ ] Refuses a stale export; documented round trip
