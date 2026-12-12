---
id: P1-06
title: First release 0.1.0
status: done
depends: [P0-02, P1-05]
adr: []
---

## Acceptance

- [x] Placeholder 0.0.1 published to hold the npm name
- [x] Spike done and findings applied (P0-02)
- [x] Changesets give 0.1.0 (a minor changeset; a patch alone would collide with the 0.0.1 placeholder)
- [x] npm trusted publishing and release environment configured
- [x] 0.1.0 published, GitHub Release, MCP Registry entry
- [x] Placeholders `0.0.1` and `0.0.0-stage` deprecated

Released 2026-12-11: `mirakl-bridge@0.1.0` on npm (`latest`, with provenance), GitHub Release `v0.1.0`, and
`io.github.mhidalgo-lab/mirakl-bridge` 0.1.0 in the MCP Registry. The registry refused the first attempt (a
`server.json` description over 100 characters); the pipeline now checks that limit in lint and finishes a partly
done release when the workflow runs again.
