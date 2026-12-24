# ADR-0022: Identity, sessions and the admin panel (Phase 4)

- Status: accepted (amended during P4-03: panel pages send `Referrer-Policy: same-origin`, see "The panel"; amended during P4-09: device tokens for someone else are owner-only, see "Roles and CSRF"; identities of generic OIDC and Cloudflare Access are stored as `<issuer>|<sub>` and `<team>|<sub>`, re-authentication through OIDC needs a fresh `auth_time`, panel requests and successful sign-ins are also limited per person, and email binding trusts every enabled provider, so enable only providers that verify email ownership, see "Consequences")
- Date: 2026-12-16

- Amended by [ADR-0039](0039-sign-in-assurance-and-ending-every-session.md): an Access re-authentication needs a recent
  Access login (not only a verified assertion), providers can be required to prove recency or send `amr`/`acr`, another
  site cannot start a sign-in, and an owner can end every session.

## Context

Until Phase 3 the team server knows people only through tokens: admin tokens for the admin API and CLI, device tokens
for MCP clients, and a one-time link for the first owner (ADR-0021). Phase 4 lets people sign in with an identity
provider and use a server-rendered panel: owners and admins manage the server there, members connect their clients and,
where a workspace allows it, store their own Mirakl key. Sign-in, sessions, the URLs of the panel, the environment
that configures providers, the new workspace mode and the new storage are contracts; OAuth for MCP clients (Phase 5)
builds its consent screen on them. The repository owner decided four questions on 2026-12-16 (recorded in
`docs/pending-decisions/phase-4.md`).

## Decision

**Providers.** Google, GitHub, Cloudflare Access and one generic OpenID Connect provider, each enabled by its
environment variables and configured by the host operator only (never stored, never editable in the panel, so an admin
who gets into the panel cannot point sign-in at a provider they control). Google and the generic provider use the
authorization-code flow with PKCE (S256), `state` and `nonce`; their ID tokens are verified with `jose` (pinned, web
runtime): asymmetric algorithms only, keys from the issuer's JWKS (cached, refetched on an unknown `kid` with a
cooldown), exact `iss`, `aud` = client id, `exp`/`iat` with 60 s skew, `nonce`. GitHub is OAuth 2.0 without ID tokens:
code with PKCE and `state`, then `GET /user` and `GET /user/emails`; only the primary, verified email counts. Cloudflare
Access: the `Cf-Access-Jwt-Assertion` header, verified against `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`
with `aud` = the application's AUD tag; no redirect flow. The flows are our own code over `jose` (no OIDC framework).
An email counts only when the provider says it is verified (`email_verified` true, GitHub's verified primary email,
Access's assertion); otherwise the sign-in is refused.

**Requests to providers.** A separate identity fetch in `packages/auth` (not core's `outbound.ts`, which stays limited to
Mirakl): https only (a loopback provider only with `MB_TEST_MODE`), only to the hosts of the enabled providers (the
fixed Google, GitHub and Access hosts; for the generic provider, the issuer and the https endpoints its discovery
document names), no redirects followed, 10 s timeout, responses capped at 1 MiB before parsing, and on `serve` the
same private-address check as instance hosts (unless `MB_ALLOW_PRIVATE_ADDRESSES`). AGENTS.md rule 7 is amended to say
so. Provider answers are never rendered or logged; errors become our own codes.

**Environment** (`serve` and the Worker; client secrets as Worker secrets): `MB_GOOGLE_CLIENT_ID`,
`MB_GOOGLE_CLIENT_SECRET`, `MB_GOOGLE_HOSTED_DOMAIN` (optional `hd` check); `MB_GITHUB_CLIENT_ID`,
`MB_GITHUB_CLIENT_SECRET`; `MB_OIDC_ISSUER`, `MB_OIDC_CLIENT_ID`, `MB_OIDC_CLIENT_SECRET`, `MB_OIDC_LABEL` (button
text, default "Single sign-on"), `MB_OIDC_SCOPES` (default `openid email profile`, must include `openid`);
`MB_CF_ACCESS_TEAM`, `MB_CF_ACCESS_AUD`; `MB_LOGIN_ALLOW_DOMAINS` (comma-separated email domains whose verified sign-ins
are auto-provisioned as members); `MB_SESSION_IDLE_MINUTES` (default 30, 5 to 1440), `MB_SESSION_MAX_HOURS` (default 12,
1 to 168). A half-configured provider (an id without its secret, an issuer without a client id) stops the server with
the name of the missing variable. With no provider enabled the panel answers the sign-in page with "no sign-in
configured" and everything from Phases 2–3 works as before.

**Who may sign in (invite plus domain allowlist).** An identity is `(provider, subject)`; provider is `google`,
`github`, `oidc` or `cf-access`. A person has at most one bound identity. A sign-in:
1. matching a bound identity signs that user in (refused if the user is disabled);
2. otherwise, with a verified email equal to an existing user's email and that user having no identity yet, binds the
   identity to that user (the admin who created the user invited them) and signs in;
3. otherwise, with a verified email whose domain is in `MB_LOGIN_ALLOW_DOMAINS` and no user with that email, creates a
   member (name from the provider, at most 100 characters, our own sanitising) and binds the identity;
4. otherwise is refused, with the same page and the same audit row for every reason.
Auto-provisioning never creates an admin or an owner. Binding is one guarded batch (the identity insert holds only while
the user still has no identity), so two concurrent first sign-ins bind at most one identity. Unbinding (the next sign-in
binds again by email) is an admin action; unbinding an owner or an admin is owner-only.

**First owner with sign-in.** The one-time code of ADR-0021 (`settings` row `bootstrap.code`, SHA-256 and expiry) can now
also be redeemed by a signed-in identity: a sign-in that matches no user on a server with no owner shows
`/auth/setup`, a form where the person pastes the code (POST body only, never a URL, never logged). Redeeming creates the
owner from the identity's verified email and name and binds the identity, in the same guarded batch as ADR-0021
(`bootstrap.consume` first). On `serve`, `mirakl-bridge admin setup-code` (local, needs `MB_DATABASE`) writes a fresh
code (replacing an unused one) and prints it once to the terminal; it refuses when an owner exists. The fragment link
and `admin init` keep working. The server keeps at least one enabled owner: demoting, disabling or erasing the last
owner is refused.

**Sessions.** Server-side, in a new `sessions` table: the cookie holds `<session id>.<32 random bytes base64url>`; only the
SHA-256 of the secret is stored, with the user, identity, provider, `created_at`, `authenticated_at`, `last_seen_at`
(written at most once a minute) and `expires_at` (absolute). Idle and absolute limits from the environment. Cookie
`__Host-mb_session` (`Secure; HttpOnly; SameSite=Lax; Path=/`), or `mb_session` without `Secure` on an `http` loopback
public URL. A sign-in always creates a new session (no fixation) and at most 20 live sessions per user are kept (the
oldest is ended). Signing out deletes the row. Disabling, erasing, demoting or unbinding a user ends all their sessions in
the same batch. Expired rows are purged with the audit purge. The state between the redirect and the callback (provider,
`state`, `nonce`, PKCE verifier, return path, 10-minute expiry) is a sealed cookie `__Host-mb_signin` (AES-GCM under a
key derived with HKDF from the current master key, info `mirakl-bridge signin-state v1`), so an anonymous visitor causes
no storage write; it is single-use (cleared on the callback) and bound to the browser that started the flow.

**Roles and CSRF.** Every panel route checks the role on the server: `/admin/*` needs owner or admin, `/account/*` any
signed-in person. The rules of the admin API apply unchanged, because panel and API call the same operations (handler
bodies move into shared functions in `packages/http-app/src/admin/`; one authorization check, one audit row per
change). Only owners create, promote, demote, disable, erase or unbind admins and owners. Amended during P4-09 (owner decision 5, `docs/security/phase-4-review.md` A1): a device token for someone else is owner-only and needs re-authentication in the panel, on a `personal` workspace nobody, owners included, makes a device token for anyone but themselves, and admins make device tokens only for themselves; this lives in the shared `createToken` operation, so the admin API, the panel and `admin token create --user` all follow it, and a refused attempt leaves a `refused` audit row. Every change is a POST with a
CSRF token (HMAC-SHA256 of the session secret, compared in constant time) and passes the existing Origin check; GET
never changes anything. **Re-authentication** for sensitive actions (instances, credentials, roles, owner-only data
switches, erasure, unbinding, admin-token revocation, personal keys): the session's `authenticated_at` must be under 10
minutes old, otherwise the person signs in again (with `prompt=login`/`max_age=0` where the provider supports it) and
returns to the form. Panel requests share a per-session limit of 120 a minute; failed sign-ins count toward the client
address's authentication-failure limit.

**The panel.** `packages/admin-ui` (web runtime): server-rendered Hono JSX, no client framework, no third-party script,
style or font. It only renders (no storage, no `fetch`); routing, sessions and operations live in
`packages/http-app/src/panel/`. Every page works without JavaScript; a small first-party script may enhance (copy
buttons). Content-Security-Policy on every panel page: `default-src 'none'; script-src 'self'; style-src 'self';
img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'` (no `unsafe-inline`), plus `no-store`,
`nosniff` and `Referrer-Policy: same-origin` (not `no-referrer`: under it browsers send `Origin: null` on form POSTs,
which the Origin check refuses; `same-origin` still sends nothing to other sites). Lists use keyset paging (`after` cursors, never offsets) and a fixed page size. Upstream
text (anything Mirakl returned) is never rendered; shop names from `list_shops` in the shop picker are shown escaped
and length-capped as data, as the admin API returns them.

**URLs** (amending ADR-0018 and ADR-0021): `GET /` (redirects to `/account` or `/auth/sign-in`), `/auth/sign-in`,
`/auth/start/<provider>`, `/auth/callback/<provider>`, `/auth/setup`, `/auth/reauth`, `POST /auth/sign-out`;
`/account/*` (connect page, own devices, own keys); `/admin/*` (owner and admin screens, besides the existing
`/admin/bootstrap` and `/admin/api/v1/*`); `/assets/<name>.<hash>.<ext>` (immutable static files). Operators who keep
`/admin/` behind their proxy still give members `/auth/`, `/account/` and `/assets/`.

**Personal workspaces (bring your own key).** A third workspace mode `personal` beside `stored` and `pass-through`: the
workspace has an instance and a role but no shared credential. Each person with a grant stores their own key from
`/account` (or an admin does it for them through `PUT /admin/api/v1/workspaces/<id>/grants/<user>/key`); the key is a
credential row owned by that user (`credentials.user_id`), sealed like any other, always for the workspace's instance
(the person never chooses an address), probed on save (P2-13) and refused unless it authenticates with the workspace's
role. The grant points at it (`grants.credential_id`). A call uses only the caller's own credential; a person without a
key gets `MB_WORKSPACE_UNAVAILABLE` with a hint to store one. Upstream limits are per credential as before. A member can
see, replace and delete only their own keys and see and revoke only their own devices; admins see key metadata (hint,
validation) and can delete it. Deleting a grant or erasing the person deletes the key. At most one key per person and
workspace, and at most 20 personal keys per person.

**Storage** (migration 3): tables `identities` (`id`, `user_id`, `provider`, `subject`, `email`, `created_at`,
`last_sign_in_at`; unique `(provider, subject)`, unique `user_id`) and `sessions` (above); `credentials.user_id`
(nullable), `grants.credential_id` (nullable); the `workspaces` table is rebuilt to accept `mode = 'personal'` with
`credential_id` NULL. Export bundles (ADR-0021) gain the `identities` table, never `sessions`.

**Audit actions added**: `auth` kind `signin.ok`, `signin.refused` (throttled like other refusals), `signout`,
`setup.redeem`; `admin` kind `identity.bind`, `identity.unbind`, `session.revoke`, `personal-key.set`,
`personal-key.delete`. Rows hold ids, provider names and codes only: never an email from a refused sign-in, a code, a
cookie or a provider answer.

**Testing.** A fake identity provider (loopback, `MB_TEST_MODE`) serves discovery, JWKS, authorize, token and the GitHub
user endpoints, with switches for every refusal (wrong `iss`/`aud`/`nonce`, expired, unverified email, `alg` swap,
unknown `kid`). The panel has a Playwright suite (which also produces the guide's screenshots) and a ZAP baseline scan,
weekly and on release; both run against `serve` with the fake marketplace and the fake provider.

## Consequences

Members get a panel without the operator handing out admin tokens, and Phase 5's consent screen has a signed-in person.
The server now makes requests to identity providers, a second, narrow outbound path. New contracts: the URLs, the
environment variables, the `personal` mode, the setup command, migration 3 and the audit actions above. The release is
0.5.0. Admin tokens and the CLI stay the path for automation and recovery.

Amended during P4-09 (review): email binding trusts every enabled provider equally, because a person an admin created
is bound to whichever identity first arrives with that verified email. Enable only providers that verify email
ownership. Re-authentication is as strong as the provider allows: generic OIDC must report a fresh `auth_time` (the
request carries `max_age=0` and `prompt=login`); Google is asked for `auth_time` through `claims` and a stale one is
refused, but Google sends it only when the project enables it, so without it Google's round trip counts (like GitHub's);
Cloudflare Access counts a freshly verified assertion and leaves the
real control to Access's own session policy, and GitHub cannot be forced to prompt.
