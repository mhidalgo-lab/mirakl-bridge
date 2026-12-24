# ADR-0039: What counts as a recent sign-in, required claims, and ending every session (amends 0022)

- Status: accepted
- Date: 2026-12-24

## Context

The ASVS mapping (`docs/security/asvs-l2.md`) left these open. ADR-0022 counted any valid Cloudflare Access assertion
as a re-authentication, did not read `amr` or `acr`, let a link on another site start a sign-in, and let an owner end
sessions only person by person. The repository owner decided on 2026-12-24 that Access must show a recently issued
login before a sensitive action, that GitHub, and Google without `auth_time`, keep working and are documented as weaker,
and that an opt-in setting refuses sensitive actions when the provider cannot prove a recent sign-in.

What the providers say (their documentation, read on 2026-12-24):

- **Cloudflare Access.** The `iat` of the application token is when that token was issued. When an application token
  expires, Access issues a new one from its global session without any login, so `iat` cannot prove a recent login.
  The team's `/cdn-cgi/access/get-identity` endpoint, called with the token as the `CF_Authorization` cookie, documents
  its `iat` as "when the user logged in". `/cdn-cgi/access/logout?returnTo=` ends the person's Access session (for every
  application) and returns them.
  ([application token](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/application-token/),
  [session management](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/))
- **OpenID Connect.** `auth_time` is required when the request has `max_age`; `acr` and `amr` are optional
  ([Core 1.0](https://openid.net/specs/openid-connect-core-1_0.html)).
- **Google** returns `auth_time` and `amr` only when asked through `claims` and enabled in the project's settings, and
  documents no `acr` ([guide](https://developers.google.com/identity/openid-connect/openid-connect)).
- **GitHub** is OAuth 2.0 without an ID token: no `auth_time`, `amr` or `acr`, and no way to force a prompt.
- **Access `amr`.** Cloudflare says Access stores the identity provider's authentication methods in the JWT when the
  provider shares them; the documented payload table does not list the claim
  ([MFA requirements](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/mfa-requirements/)).

None of this was tried against a live Cloudflare Access, Google or GitHub account.

## Decision

**Access re-authentication** needs a login time from `get-identity` at most five minutes old. The assertion's own `iat`
is not used. The answer must name the same email as the verified assertion. If the time cannot be read, the sign-in
works and never counts as recent; a fixed reason code is logged, and the re-authentication shows a page that points to
the command line and the admin API instead of asking for a logout that would not help. The session's `authenticated_at` is that login time (or 0), so an ordinary sign-in
through an old Access session is not recent either. The re-authentication page of an Access session links to
`/cdn-cgi/access/logout?returnTo=` itself; nothing on the way back redirects by itself, so there is no loop.

**Without a stated time.** Generic OpenID Connect and Access sign-ins without a login time are never recent
(`authenticated_at = 0`). The owner's two exceptions are GitHub, and Google when it omits `auth_time`: they count as just
made. Every Google sign-in asks for `auth_time` as a voluntary claim (`essential: false`), and an old value is honoured.
Google documents that the claim is left out when the project has not enabled it
([security bundle](https://developers.google.com/identity/siwg/security-bundle)); its examples use `essential: true`,
and OIDC Core 5.5.1 forbids an error for a claim that is not returned, essential or voluntary. Not tried live.

**Proof on request.** `MB_REAUTH_REQUIRE_PROOF=true` (default `false`) removes the two exceptions. Where signing in again
cannot help (GitHub, or a provider answering a re-authentication without `auth_time`) the panel says so and points to
another provider, the command line and the admin API. The server warns at boot when no enabled provider can prove it.

**Required claims.** `MB_LOGIN_REQUIRE_AMR` and `MB_LOGIN_REQUIRE_ACR` (comma-separated, default unset). A sign-in or
re-authentication must carry one of the listed `amr` values and one of the listed `acr` values, of whichever settings are
set. For Access, `amr` comes from the assertion, else from the `get-identity` answer after its email check.
A missing claim refuses the sign-in, from every provider, before anyone is bound or created. Google is asked for
`amr` and generic OpenID Connect for the `acr` values (`acr_values`). Without these settings the server assumes a single
factor: enforce multi-factor authentication at the provider.

**Starting a sign-in.** `/auth/start/<provider>` starts only when `Sec-Fetch-Site` is `same-origin`, `none` or absent;
otherwise it redirects to the sign-in page. Absent is allowed: every current browser sends the header over https, another
site cannot strip it, and refusing would trap old browsers on the sign-in page. Cloudflare Access comes back through the
team's domain, which a browser reports as cross-site, so the sign-in page also gives the Access button a random value
held in a `__Host-mb_intent` cookie; a matching pair starts the sign-in.

**Every enabled provider is trusted for every verified email.** Accepted risk, not a per-invitation provider: that
would need a migration, an admin API field, a CLI option and a form field, to protect against an operator enabling a
provider that lies about email ownership. Such a provider could also take any other not yet bound person. Enable only
providers that verify email ownership.

**End every session.** Owner only: `POST /admin/api/v1/sessions/end-all` (answers `{ "ended": n }`), `admin session
end-all`, and a panel action on Users with re-authentication and confirmation. It is one `DELETE` of the sessions table
in the same batch as its `session.revoke-all` audit row, on SQLite and D1. The acting owner's session ends too: after an
incident it may be the stolen one. A sign-in that completes afterwards makes a new session. Device tokens, admin tokens,
OAuth grants and provider sessions are not panel sessions and are not touched; the page and the CLI say where to revoke
them.

## Consequences

- An Access re-authentication may need a logout of Access, which signs the person out of every Access application.
  Access may then get the login from a live provider session without a password prompt.
- Every Access sign-in makes one more request to the team's domain. An Access application with a binding cookie may
  refuse it; then no Access session is ever recent.
- With the settings off, GitHub and Google without `auth_time` keep counting a fresh sign-in as recent. Known weakness:
  both round trips may be silent.
- A generic provider that sends no `auth_time` in ordinary ID tokens now needs a re-authentication (which sends
  `max_age=0`, so a conforming provider states the time) before a sensitive action; one that never sends it cannot make
  such changes in the panel.
- A Google project with `auth_time` enabled and a person with an old Google session: Google cannot be forced to prompt,
  so they may have to sign out of Google first.
- Turning a required-claim setting on does not end existing sessions: end every session after changing it.
- New names in the public contract: the three variables, the admin route and the CLI command.
