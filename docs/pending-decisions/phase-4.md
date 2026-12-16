# Decisions (Phase 4)

Questions only the owner could answer, raised while starting Phase 4. All four were decided on 2026-12-16.

| # | Question | Decision | Where |
|---|---|---|---|
| 1 | Sign-in: an OIDC framework, or our own flows? | Our own authorization-code + PKCE flows, with `jose` (pinned) for JWT and JWKS verification. | ADR-0022 |
| 2 | How does a sign-in become a user? | Invite plus domain allowlist: bind by verified email to an existing user once, then by provider and subject; emails in `MB_LOGIN_ALLOW_DOMAINS` are auto-created as members; never admins or owners. | ADR-0022 |
| 3 | How is "bring your own Mirakl key" modelled? | A third workspace mode, `personal`: no shared credential; each person stores their own key, used only for their own calls. | ADR-0022, P4-07 |
| 4 | Where do identity-provider settings live? | Environment only (Worker secrets for client secrets), including the domain allowlist; never stored or editable in the panel. | ADR-0022 |

Raised by the Phase 4 security review (P4-09), decided 2026-12-16:

| # | Question | Decision | Where |
|---|---|---|---|
| 5 | Admins could mint device tokens for anyone with a grant (a Phase 2 residual); with Phase 4 that reaches personal keys and data behind the owner-only switches. | Device tokens for someone else are owner-only, with re-authentication; on a personal workspace nobody but the key holder mints one. Admins mint only their own. | ADR-0022 amendment, `docs/security/phase-4-review.md` A1 |
