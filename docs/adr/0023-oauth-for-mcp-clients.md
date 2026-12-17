# ADR-0023: OAuth 2.1 for MCP clients (Phase 5)

- Status: accepted (amended after the Phase 5 review, `docs/security/phase-5-review.md`: OAuth is off unless `MB_OAUTH=true` (owner decision 5); refusals after the client is verified render a page instead of redirecting; the per-client token limit is per client and address; consent forms are single use; see "Amendments")
- Date: 2026-12-17

## Context

Until Phase 4 an MCP client reaches a team server only with a device token that a person copies from the panel into
the client's configuration. claude.ai on the web, the Claude mobile apps and most IDEs can't take a pasted header: they
expect the server to be an OAuth protected resource and to name an authorization server where a person signs in and
consents. The MCP authorization specification (revision 2026-07-28) asks for OAuth 2.1 with PKCE, Protected Resource
Metadata (RFC 9728), Authorization Server Metadata (RFC 8414), resource indicators (RFC 8707) and audience-bound
tokens. Client ID Metadata Documents (CIMD, draft-ietf-oauth-client-id-metadata-document) are the recommended way for a
client with no prior relationship to register; Dynamic Client Registration (RFC 7591) is kept for older clients but
deprecated. Phase 4 gave the server signed-in people, sessions, CSRF and a panel; this ADR builds the authorization
server on them. The repository owner decided four questions on 2026-12-17 (`docs/pending-decisions/phase-5.md`).

This OAuth is unrelated to Mirakl's own OAuth (client credentials to the Mirakl authentication host), which stays a
credential kind.

## Decision

**Roles.** The team server is both the authorization server and the protected resource. The issuer is the origin of
`MB_PUBLIC_URL` (no path). Each workspace endpoint `/w/<slug>/mcp` is its own resource; a token opens exactly one
workspace for one person, like a device token. OAuth is served when at least one sign-in provider is enabled (ADR-0022)
and `MB_OAUTH` is `true`; otherwise every path below answers 404 and nothing else changes. Device tokens (`mbd_`)
keep working beside OAuth.

**URLs** (amending ADR-0018 and ADR-0022):
- `GET /.well-known/oauth-protected-resource/w/<slug>/mcp`: RFC 9728 metadata. `resource` is `<origin>/w/<slug>/mcp`,
  `authorization_servers` is `[<origin>]`, `scopes_supported` is `["mirakl:read"]`, `bearer_methods_supported` is
  `["header"]`. The same document (with that slug) answers for any well-formed slug, so it reveals nothing about which
  workspaces exist; a malformed slug is 404.
- `GET /.well-known/oauth-authorization-server`: RFC 8414 metadata. `response_types_supported` `["code"]`,
  `grant_types_supported` `["authorization_code","refresh_token"]`, `code_challenge_methods_supported` `["S256"]`,
  `token_endpoint_auth_methods_supported` `["none"]` (plus `client_secret_basic` and `client_secret_post` while DCR is
  on), `client_id_metadata_document_supported: true`, `authorization_response_iss_parameter_supported: true`,
  `scopes_supported` `["mirakl:read"]`, `revocation_endpoint`, and `registration_endpoint` only while DCR is on.
  OpenID Connect discovery is not served.
- `GET /oauth/authorize` and `POST /oauth/authorize` (the consent decision), `POST /oauth/token`, `POST /oauth/revoke`
  (RFC 7009), `POST /oauth/register` (RFC 7591, only while DCR is on).
- The metadata documents, `/oauth/token`, `/oauth/revoke` and `/oauth/register` answer CORS (`Access-Control-Allow-Origin:
  *`, no credentials, preflight for `POST` with `content-type` and `authorization`) and are exempt from the Origin check
  of L-205, because browser-based clients call them from their own origin. They take no cookie. `/oauth/authorize` and
  the MCP endpoints keep the Origin check.

**Grants and scope.** Only the authorization-code grant with PKCE (`S256`, `code_challenge` required, verifier 43 to 128
unreserved characters) and the refresh-token grant. No implicit, password, client-credentials or device grant; a
`response_type` other than `code` is refused. One scope, `mirakl:read`. A request without a scope gets it; other scope
values are ignored (a token never carries more than `mirakl:read`), and the token response names the scope granted.
Phase 7 adds a write scope (P7-05). What a token can do is the person's grant on the workspace, exactly as for a
device token: consent cannot widen or narrow it (owner decision 3).

**Resource indicators.** `/oauth/authorize` requires `resource`, which must equal `<origin>/w/<slug>/mcp` of an existing
workspace, byte for byte. The token request may repeat it and must then equal the code's. A token is bound to that
workspace: presented at another workspace's endpoint it gets the same 401 as an unknown token.

**Clients: CIMD** (owner decision 2). A `client_id` that is an `https` URL is a Client ID Metadata Document. The URL
must have a path, no fragment, no user info, no dot segments, the default port, and at most 256 characters
(`http://127.0.0.1` with a port only with `MB_TEST_MODE`). The document is fetched through a client-metadata fetch in
`packages/auth` like the identity fetch of ADR-0022: https only, no redirects, 5 s, 16 KiB cap before parsing, JSON
only, and on `serve` the private-address check of instance hosts (unless `MB_ALLOW_PRIVATE_ADDRESSES`). With
`MB_OAUTH_CLIENT_HOSTS` (comma-separated host names, `*.example.com` for a domain and its subdomains) only those hosts are
fetched; without it any public host is. The document must name the same `client_id`, 1 to 10 `redirect_uris`, a
`token_endpoint_auth_method` of `none` (or none at all), `grant_types` within `authorization_code` and `refresh_token`,
`response_types` within `code`; `client_name` is optional; logos and other URLs are ignored and never fetched or
shown. The validated fields are stored in `oauth_clients` and reused until they are older than the document's
`Cache-Control: max-age`, bounded to 5 minutes and 24 hours (1 hour without one); a stale record is fetched again at
the next authorization, never on the token endpoint. A fetch or validation failure refuses the authorization.
Documents are fetched only for a signed-in person (below), so an anonymous visitor cannot make the server fetch.

**Clients: DCR** (owner decision 2). `POST /oauth/register` exists only while the owner switch `oauth.dcr` (a `settings`
row, set in the panel or the admin API, owner only, with re-authentication) is on; it is off by default. It accepts
`redirect_uris` (1 to 10), `client_name`, `grant_types`, `response_types` and `token_endpoint_auth_method` (`none`,
`client_secret_basic` or `client_secret_post`). It answers 201 with a `client_id` (`dcr_` and 22 random base64url
characters) and, for a confidential client, a `client_secret` (`mbs_` and 43 base64url characters, shown once, stored
as its SHA-256, no expiry). Caps: 10 registrations per hour per client address, at most 500 DCR clients in all; a DCR
client nobody consented to within 24 hours is deleted. Turning the switch off refuses new registrations and new
authorizations of DCR clients; devices already made keep working until revoked.

**Redirect URIs.** `https` URLs without fragment or user info; `http` only to a loopback host (`127.0.0.1`, `[::1]`,
`localhost`); or a private-use scheme of a native app (RFC 8252 §7.1), except `javascript`, `data`, `file`, `vbscript`,
`about`, `blob`, `filesystem`, `ws` and `wss`. At most 512 characters. The `redirect_uri` of an authorization request
must equal a registered one exactly, except that the port of a loopback `http` URI is ignored (RFC 8252 §7.3). The
token request's `redirect_uri` must equal the authorization request's.

**Authorization and consent** (owner decision 3). `GET /oauth/authorize`:
1. checks the parameters' syntax (no fetch, no storage); a malformed request gets an error page;
2. without a session, redirects to `/auth/sign-in` with the authorization URL as the return path (`safeReturn` accepts
   `/oauth/authorize` with a query of at most 2048 characters);
3. with a session, resolves the client (CIMD fetch or DCR row; a disabled client is refused) and checks `redirect_uri`.
   Every failure up to here renders an error page and never redirects, so the server is not an open redirector;
4. from here a refusal goes back to the client as `error=…&state=…&iss=…`: a `resource` that is not a workspace the person
   holds a grant on (`access_denied`), a DCR client while DCR is off (`unauthorized_client`), a missing PKCE challenge
   or a method other than `S256` (`invalid_request`).
Then the consent page shows: the client's name (sanitised: at most 60 characters, no control, format or bidirectional
characters, white space collapsed; "Unnamed client" without one) next to what was verified about it, the host of the
`client_id` URL for CIMD ("from claude.ai") or "registered on this server, not verified" for DCR, never one without the
other; where it will return (the redirect URI's host, or its scheme for a native app); the workspace's name and slug, its
role (operator or seller), the tool groups and the customer-data and accounting switches of the effective grant; and
who is signed in. Approve and Deny are one POST form with the CSRF token of ADR-0022 and the authorization request
sealed into a hidden field (AES-GCM under a key derived with HKDF from the current master key, info `mirakl-bridge
oauth-request v1`, bound to the session id, 10-minute expiry), so nothing is stored for a request nobody answers. Every
authorization shows the page; there is no remembered consent.

`POST /oauth/authorize` opens the sealed request, checks the session, the CSRF token, the grant and the client again,
and on Approve, in one guarded batch: makes a **device** (below), revokes the person's earlier OAuth device of the same
client and workspace, and stores the authorization code. It redirects to `redirect_uri` with `code`, `state` and
`iss`. Deny redirects with `error=access_denied`. Consent needs a session; it does not need re-authentication.

**Devices** ("each consent creates a device"). An OAuth device is a row of `tokens` with kind `device`, the workspace
and person of the consent, the client's name as its name, a 90-day expiry, and the new column `oauth_client_id`. Its
`hash` is the SHA-256 of 32 random bytes nobody keeps, so the row itself can't be presented as a bearer token. All
existing rules about device tokens apply to it unchanged: the cap of 10 live device tokens per person (a consent at the
cap gets a page asking to revoke a device first), revocation by the person or an admin, and revocation when the grant or
the workspace is deleted or the person is disabled or erased. Every OAuth token belongs to one device, and a token is
valid only while its device is live: revoking the device ends the whole token family at once. The per-device rate
limit, audit `tokenId` and `last_used_at` are the device's.

**Tokens** (owner decision 1). Opaque random strings stored only as their lower-case hex SHA-256, like device tokens:
authorization codes `mbc_`, access tokens `mbo_` and refresh tokens `mbr_`, each followed by 43 base64url characters
(32 random bytes). A code lives 5 minutes and is single use: a second use revokes the device the code made (RFC 6749
§4.1.2). An access token lives 1 hour. A refresh token lives 30 days from its issue and is rotated on every use: the
answer carries a new access token and a new refresh token; the device's 90-day expiry caps both. Token responses carry
`Cache-Control: no-store`. Errors on the token endpoint are RFC 6749 JSON (`error`, a fixed `error_description` of ours).

**Refresh concurrency and replay** (P5-05). Rotation is one guarded write: the old refresh token is marked rotated only
while it is unrotated and live, and the new pair is stored in the same batch. Real clients send the same refresh token
twice at once; for that, the new pair is kept sealed on the old row for 30 seconds (AES-GCM under HKDF info
`mirakl-bridge oauth-grace v1`, the old token's hash as associated data), and a second use by the same client in that
window gets the same pair again. Any other use of a rotated refresh token is a replay: the device is revoked (the whole
family), an `oauth.replay` audit row is written and the answer is `invalid_grant`.

**Client authentication.** Public clients (`none`) send `client_id` on the token and revocation endpoints. DCR
confidential clients authenticate with `client_secret_basic` or `client_secret_post`, compared by hash in constant time.
A token request whose `client_id` is not the one the code or refresh token was issued to is `invalid_grant`.

**Revocation.** `POST /oauth/revoke` takes an access or a refresh token and revokes its device, so the whole family ends;
it answers 200 whether or not the token was known (RFC 7009).

**The MCP endpoint** (P5-02). `Authorization: Bearer mbo_…` is looked up by hash through the device to the same access
row as a device token: a live access token, a live device of an enabled person, a grant on the URL's workspace (the
audience check). Every refusal is the same 401 as today. While OAuth is served, every 401 of an MCP endpoint carries
`WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/w/<slug>/mcp",
scope="mirakl:read"`, with `error="invalid_token"` when a token was presented. Pass-through workspaces take an OAuth
token like a device token, with the caller's key in `X-Mirakl-Authorization`.

**Abuse controls** (P5-06). Counters for the unauthenticated endpoints use the existing limit store, with keys that hold
an HMAC-SHA256 of the client address bucket (key derived with HKDF from the current master key, info `mirakl-bridge
limit-keys v1`), so stored counters hold no addresses: registration 10 an hour per address; `/oauth/authorize` 60 a
minute per address and per session; `/oauth/token` and `/oauth/revoke` 120 a minute per address and 60 a minute per
client; CIMD fetches 20 a minute per client host. Failed code, verifier, refresh-token and client-secret checks count
toward the authentication-failure limit of ADR-0018. Each refusal kind leaves at most one `oauth.refused` audit row per
address bucket and minute. On Workers the edge throttle of ADR-0020 covers these paths too, and the Cloudflare guide
gives a rate-limiting rule for `/oauth/*` and `/.well-known/*`. Owners and admins see the refusals of the last 24 hours,
counted by kind, in the panel.

**Panel and admin API** (P5-07). `/admin/oauth` (owner and admin): OAuth clients (kind, name, verified host, live
devices, last use), disabling and enabling a client (re-authentication; disabling revokes all its devices and refuses new
authorizations), the DCR switch (owner only, re-authentication) and the refusal counts. `/account` lists a person's
OAuth devices with their own devices, with the client's name and verified host, and they can revoke them. Admin API:
`GET /admin/api/v1/oauth/clients`, `POST /admin/api/v1/oauth/clients/<id>/disable` and `…/enable`,
`GET /admin/api/v1/oauth/settings` and `PUT /admin/api/v1/oauth/settings` (`{ "dcr": boolean }`, owner only).

**Environment** (`serve` and the Worker): `MB_OAUTH` (default `false`; `true` turns OAuth on), `MB_OAUTH_CLIENT_HOSTS`
(optional CIMD host allowlist). Lifetimes and caps are fixed defaults in this version, not settings.

**Storage** (migration 4): `oauth_clients` (`id`, `client_id` unique, `kind` `cimd`|`dcr`, `name`, `redirect_uris`
JSON, `auth_method`, `secret_hash`, `fetched_at`, `stale_at`, `created_at`, `last_used_at`, `disabled_at`);
`oauth_codes` (`hash`, device, `client`, `redirect_uri`, `resource`, `code_challenge`, `expires_at`, `used_at`);
`oauth_tokens` (`hash`, `kind` `access`|`refresh`, device, `client`, `expires_at`, `rotated_at`, `grace_sealed`,
`grace_until`); `tokens.oauth_client_id`. Expired codes and tokens are purged with the audit purge and the Worker cron.
Export bundles (ADR-0021) carry `oauth_clients` and the device rows, never codes or tokens: after a migration, clients
refresh, fail, and the person consents again.

**Audit actions added:** `auth` kind `oauth.consent`, `oauth.deny`, `oauth.code`, `oauth.replay`, `oauth.revoke`,
`oauth.register`, `oauth.refused` (throttled); `admin` kind `oauth.client.disable`, `oauth.client.enable`,
`oauth.dcr.set`. Rows hold ids, client row ids and our own codes only: never a token, a code, a verifier, a secret, a
redirect URI or a fetched document.

**Testing.** Conformance tests for every endpoint and refusal; storage contract tests on SQLite and D1; an end-to-end
suite where the MCP SDK's client discovers, authorizes through the consent page, calls tools, refreshes and is
revoked, against `serve` with the fake identity provider and the fake marketplace (P5-08). Real clients are checked by
the maintainer and listed with date and version in the compatibility matrix.

## Amendments (Phase 5 review, 2026-12-17)

- **Off by default** (owner decision 5): `MB_OAUTH` defaults to `false`, so an upgrade never adds the endpoints by itself.
- **No redirect without a click on refusals.** After the client and its redirect address are verified, refusals of
  `GET /oauth/authorize` (no grant on the workspace, a bad `response_type`, PKCE or `resource`, DCR off) render an error
  page with a "Return to …" link that carries `error`, `state` and `iss`; only Approve and Deny redirect by themselves.
  Redirect addresses refuse operating-system handler schemes too (`ms-*`, `search-ms`, `shell`, `jar`, `intent` and
  others).
- **Limits.** The per-client limit of the token and revocation endpoints is kept per client and client address (one
  address can no longer throttle a shared public client); without a usable address it falls back to the client alone.
  Registration and authorization counters use one shared bucket when there is no address. A session may make the server
  fetch at most 10 new client metadata documents per 10 minutes.
- **Single-use consent.** The sealed request carries a nonce spent by the first decision.
- **Storage.** The sealed grace pair is cleared as soon as its window ends. Codes are kept until the dead-retention
  cutoff, so a late second use still revokes the device. Only DCR apps never approved are purged after 24 hours; enabled
  CIMD apps without devices are purged with the retention cutoff. Both kinds of code reuse write `oauth.replay`.

## Consequences

claude.ai, the mobile apps and IDEs can connect with a sign-in and a consent instead of a pasted token, and each
connection is a device a person can see and revoke. New contracts: the URLs, the scope name, the token prefixes, the
environment variables, migration 4 and the audit actions above. The server makes one more kind of outbound request
(client metadata documents), only for signed-in people and through its own hardened fetch; AGENTS.md rule 7 is amended
to say so. DCR is there for older clients but off unless an owner turns it on. Write scopes, remembered consent and
narrowing at consent are left to later ADRs.
