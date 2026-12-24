---
id: P9-11
title: Sign-in assurance and federated sessions
status: done
priority: medium
depends: [P9-06]
adr: [22, 39]
---

## Scope

Open rows of `docs/security/asvs-l2.md`: V6.1.3, V6.3.3, V6.3.4, V6.8.1,
V6.8.4, V7.1.1, V7.1.3, V7.5.1, V7.6.1, V7.6.2.

## Risk

- Multi-factor authentication is whatever the identity provider does. The server does not read `acr` or `amr` and
  does not say what it assumes. An owner without a second factor at the provider is protected by a password only.
- With several providers enabled, the first sign-in of an invited person binds to whichever provider asserts the
  invited email as verified.
- A cross-site link to `/auth/start/<provider>` creates a panel session without a click when the provider session is
  live. The person signed in is the visitor, so the impact is low.
- The guide does not say what happens to the server session when the provider session ends.

- Sensitive actions accept a weak re-authentication: any valid Cloudflare Access assertion is stamped as recent,
  and GitHub, and Google without `auth_time`, can return without prompting. A stolen open browser can then change
  roles or credentials.
- No one document lists the authentication pathways with their strength, and the longest session settings have no
  stated justification.

## Proposed change

- Require a fresh `iat` or `auth_time` for Access re-authentication, or say that Access cannot do it and refuse
  sensitive actions there; offer a setting to require a provider that can prove re-authentication (ADR).
- One table of pathways, strength and lifetimes in the admin panel guide, with the reason for the session limits.

- Document the assumption (single factor unless the provider says otherwise) and tell operators to enforce MFA at the
  provider.
- Optional setting to require given `amr` or `acr` values (a new env name: ADR).
- Optional per-invitation provider, or a documented statement that every enabled provider is trusted for every email.
- Start a provider round trip only for a same-origin or direct navigation (`Sec-Fetch-Site`), else show the sign-in
  page.
- Admin panel guide: session coordination with the provider (no single logout, what re-authentication does).

## Acceptance

- [x] Each row is met, or recorded as an accepted risk with its reason

## Done

- ADR-0039. Access re-authentication reads the login time from `get-identity`; the assertion's `iat` is not used.
- `MB_REAUTH_REQUIRE_PROOF`, `MB_LOGIN_REQUIRE_AMR`, `MB_LOGIN_REQUIRE_ACR` (off by default), with boot warnings.
- `/auth/start/<provider>` starts only for `Sec-Fetch-Site` `same-origin`, `none` or absent; Access also accepts the
  value the sign-in page gave its button.
- Admin panel guide: pathways, strength, lifetimes, the reason for the limits, provider sessions.
- After review: a generic provider without `auth_time` is never recent; Access without a login time has its own page
  and a logged reason; Google is asked for `auth_time` at every sign-in; Access `amr` falls back to `get-identity`.
- Evidence: `packages/http-app/test/panel-assurance.test.ts` (Node and Worker), `packages/auth/test/identity`.
- Met: V6.1.3, V6.8.4, V7.1.1, V7.1.3, V7.6.1, V7.6.2. Partly, as accepted risk or owner decision (ADR-0039): V6.3.3,
  V6.3.4, V6.8.1, V7.5.1.

## Open

- Not tried against a live Cloudflare Access: `get-identity` with the application token from a server, the meaning of
  its `iat` after a silent token renewal, the logout link, and `amr` in the assertion.
- Not tried against live Google: `amr` and `auth_time` through the `claims` parameter.
