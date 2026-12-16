# Phase 4 security review (P4-09): identity, sessions, panel, personal workspaces

Scope: `git diff main...feat/p4-screens` (ADR-0022). Focused review (guidance mode): three source-only hunters
(sign-in boundary; sessions, CSRF and role boundaries; personal keys, XSS and secrets) plus a `/code-review high`
pass. No target code was executed for the review. Every finding below was cross-checked against the source.

## Confirmed

| # | Severity | Finding | Where | Fix |
|---|---|---|---|---|
| A1 | high | An admin can mint a device token for another person who has a grant and receives it. On a `personal` workspace the token runs on that person's own Mirakl key (breaks P4-07 "only usable by that member"); through an owner's grant with customer-data/accounting on, it reaches data the owner-only switches gate. Found by all three hunters and the code review. | `packages/http-app/src/admin/tokens.ts` `createToken` device branch; panel `POST /admin/tokens` (`panel/screens/people.ts`) | Owner decision 2026-12-16 (`pending-decisions/phase-4.md` #5): device tokens for someone else are owner-only with re-authentication; on a personal workspace nobody but the key holder can mint one. API, panel and CLI; ADR-0022 amendment; T14 updated. |
| A2 | medium | The generic credential routes of the admin API are not limited to shared credentials: `GET /credentials` and `/credentials/:id` list people's personal keys (hint, validation, user id); `POST /credentials/:id/validate` (admins) unseals a person's key and probes the marketplace with it; `PUT /credentials/:id/secret` and `DELETE` act on it. | `packages/http-app/src/admin/credentials.ts` (`validateCredential`, `replaceSecret`, `deleteCredential`, list/get routes) | Shared credentials only in those routes and operations; personal keys only through the personal-key routes. |
| A3 | medium | The per-session panel limit (120/min) is keyed by session, and successful sign-ins are not throttled, so a person can mint fresh sessions (Cloudflare Access: one GET) to reset it; each sign-in also writes a `signin.ok` row. | `panel/middleware.ts` (`ses:` key), `panel/routes.ts` (`completeSignIn`) | Add a per-user key to the panel limit; throttle successful sign-ins per user. |
| A4 | low | Unbounded rows per member: create/revoke device tokens in a loop (cap counts live tokens only; revoked and expired rows are never purged), refused personal-key saves each probe upstream with a fresh credential id and write an audit row. | `panel/screens/account.ts`, `admin/personal-keys.ts`, storage purge | Purge dead tokens with the audit retention; per-user limits on token creation and on key probes; throttle refusal audit rows. |
| A5 | low | Re-authentication cannot succeed with Cloudflare Access (the assertion's `iat` is fixed for the Access session), and is weak for GitHub and for OIDC providers that ignore `max_age=0` and send no `auth_time`. | `auth/src/identity/cf-access.ts`, `github.ts`, `oidc.ts`, `panel/routes.ts` | OIDC/Google: send `max_age=0` and require a fresh `auth_time` on re-authentication; Access: a re-verified assertion counts as the re-authentication; GitHub: document the limit. |
| A6 | low | Generic-OIDC and Access identities are keyed by `(provider, subject)` without the issuer/team, so repointing `MB_OIDC_ISSUER` lets a colliding `sub` at the new provider sign in as a bound person. | `auth/src/identity/policy.ts`, `oidc.ts`, `cf-access.ts` | Bind the issuer (team) into the stored subject. |
| A7 | info | `requireCsrf` checks the form-size cap only against `Content-Length` (a chunked body falls back to the global 1 MiB cap). | `panel/middleware.ts` | Enforce on the bytes read. |
| A8 | info | Panel headers are chosen from the raw path while routing uses the decoded one (`/%61ccount`): such pages lose the panel CSP (the outer closed CSP still applies). | `panel/index.ts` | Use the decoded path. |
| A9 | info | Demoting an admin keeps their admin tokens (refused while demoted, alive again on re-promotion); device-token names allow bidi/format characters; the personal-key field lacks `autocomplete="off"`. | `admin/users.ts`, `screens/account.ts`, `admin-ui` | Revoke admin tokens on demotion; refuse `\p{Cf}`; add the attribute. |

## Documented, not changed

- Email binding trusts every enabled provider equally: enable only providers that verify email ownership (generic OIDC accepts `email_verified: "true"`). By design (ADR-0022, decision 2); goes into the threat model and the admin guide.
- `/auth/setup` is open to any verified identity while no owner exists; the 256-bit, one-hour, single-use code is the control (as with the ADR-0021 link).
- Admins can widen grants (groups, shop allowlist) within ADR-0018; only the two data switches are owner-only.

## Checked and sound

Asymmetric-only JWT algorithms; exact `iss`/`aud`/`exp`/`iat`/`nonce`/`azp`; discovery issuer match and https endpoints;
PKCE S256; state bound to the browser and to the provider of the callback path; sealed state cookies (HKDF, AES-GCM,
purpose as associated data, expiry inside the ciphertext); setup-code redemption in one guarded batch; ASCII-only
canonical emails and exact domain match for auto-provisioning; Google `hd` from the verified token; GitHub verified
primary email only; Access team/AUD from config only; identity fetch https-only, allow-listed hosts, no redirects,
timeout and size cap; open-redirect-safe return paths; new session at every sign-in (no fixation), hashed secrets,
constant-time comparisons, idle/absolute limits, cap of 20, fresh role per request; CSRF on every POST; owner-only
rules enforced inside the shared operations (both API and panel), last-owner guard inside the statement; personal-key
access query joins only the caller's own key for the workspace's instance and role; migration 3 preserves checks,
indexes and foreign keys; no `raw()` in the panel, every data-built link through `localHref`; CSV formula-injection
defence; one-time tokens only in POST responses; no secret in logs, audit rows or redirects.

## Code review (non-security) items folded into the fix pass

`identities.touchSignIn` never called (last sign-in always empty); `signin.ok`/`signout` written as `admin` kind
instead of `auth`; re-authentication on a POST loses the way back to the form; audit filters longer than 200
characters are silently dropped (the export then returns everything in the period).
