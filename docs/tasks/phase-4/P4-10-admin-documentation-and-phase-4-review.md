---
id: P4-10
title: Admin documentation and Phase 4 review
status: done
priority: medium
depends: [P4-08, P4-09]
adr: [0022]
---

## Scope

Admin guide; phase review.

## Acceptance

- [x] Admin guide `docs/guide/admin-panel.md`, reference documents and threat model updated
- [x] Phase review: task statuses, roadmap, lessons L-223 to L-227
- [x] Release 0.5.0: npm, GitHub Release `v0.5.0`, MCP Registry, and image `ghcr.io/mhidalgo-lab/mirakl-bridge:0.5.0`

## Done

- [Admin panel guide](../../guide/admin-panel.md): enabling Google, GitHub, generic OpenID Connect and Cloudflare Access
  with the exact redirect addresses, who may sign in, sessions, the first owner, the role table and the
  re-authentication list, the three workspace modes, grants, data switches and the shop picker, the connect page,
  audit, export and usage, which paths a proxy exposes, and the residuals an operator must know. Linked from the
  README, the self-hosting guide and the Cloudflare guide, whose environment tables list the new `MB_*` variables.
- Reference: `docs/ARCHITECTURE.md` (sign-in, panel, personal mode), `docs/security/{cryptography,data-protection,logging}.md`
  (sessions, identities, sealed sign-in state, audit actions, retention), `docs/THREAT_MODEL.md` (T35 to T37; the panel is
  in scope; the old T27 row of the panel was renumbered because the Worker section already uses T27 to T34).
- Review: P4-01 to P4-09 are done and each acceptance box is backed by a test named in its file; `OpContext` of the admin
  API and the panel is one definition (`admin/ops.ts`); lessons L-223 to L-227.
- Changesets of the phase (all in `.changeset/`) describe 0.5.0 as one minor: sign-in and sessions, the panel's screens,
  personal workspaces and the connect page, `admin setup-code`, `admin user unbind`, the device-token rule for admins,
  the purge of dead tokens and sessions, and the new settings. `changeset version` has not been run.
- Open: the release itself, and the live checks that need a real identity provider and a real marketplace (people with
  access), as for earlier phases.
