# Phase 5 security review: OAuth 2.1 for MCP clients

Scope: `git diff main...feat/p5-oauth` (ADR-0023), before the fixes below. Two independent passes over the same diff: a
correctness code review (guards of the SQL batches on SQLite and D1, outcomes of consent, redemption and rotation,
revocation paths, redirect logic, protocol conformance) and a security audit (guidance mode of the security-audit
skill) that attacked the authorization server against T38–T48 and reproduced its findings as throwaway tests against
`createApp` with the repository's own harnesses. Every finding below was read end to end in the source; the ones marked
"reproduced" were also shown by a running test. Nothing critical or high was found.

## Confirmed and fixed

| # | Severity | Finding | Where | Fix |
|---|---|---|---|---|
| S1 | medium | The per-client token limit (60 a minute per client row) was charged by anyone naming a public client's `client_id`, so one address at one request a second stopped every exchange and refresh of that client for every person on the server. Reproduced. Also found by the code review. | `packages/http-app/src/oauth/token.ts`, `oauth/limits.ts` | The counter is per client and client address (HMAC key); without a usable address it falls back to the client alone. Regression: a flood from other addresses no longer refuses a valid exchange. |
| S2 | low | After the client and redirect address were verified, refusals (no grant, bad `response_type`, PKCE, `resource`, DCR off) redirected at once to the registered address with no click, which made the server a redirector for any public client host, including handler schemes such as `ms-msdt:` or `search-ms:`. Reproduced. | `oauth/authorize.ts`, `packages/auth/src/oauth/redirect-uri.ts` | Those refusals render a page with a "Return to …" link carrying the RFC 6749 error parameters; only Approve and Deny redirect by themselves. The scheme denylist adds `ms-*` and other operating-system handlers. |
| S3 | low | With no usable client address (a proxy not in `MB_TRUSTED_PROXIES`) every OAuth counter was skipped: 500 registrations went through in one loop. Reproduced. Also found by the code review. | `oauth/register.ts`, `oauth/authorize.ts` | Registration and authorization counters fall back to one shared bucket; the authentication-failure block stays skipped without an address (a shared lock-out would let one client lock everyone out). |
| S5 | low | CIMD client rows were never purged, and a member could make the server fetch and store any number of client addresses. Reproduced (growth). | `packages/storage/src/oauth.ts` purge, `oauth/authorize.ts` | Unused, enabled CIMD rows without a device are purged with the retention cutoff (disabled ones stay: an admin's decision sticks); a session fetches at most 10 new client addresses per 10 minutes. |
| S7 / C2 | low | The sealed successor pair kept for the 30-second refresh grace stayed in the database until the audit retention (90 days), so the database plus the master key gave live refresh tokens long after the window. | `storage/src/oauth.ts` | Cleared as soon as the window ends: by the next rotation of the same device, by every revocation path, and by the purge. |
| C3 | low | A code redeemed twice at the same moment (a retry) revoked the winner's device, as RFC 6749 §4.1.2 says, but without the `oauth.replay` audit row the sequential case writes. | `oauth/token.ts` | Both paths write `oauth.replay` with `code_reuse`. |
| C5 | low | The sealed consent request was not single use: a double-click or a stale tab made a second consent, which revoked the device of the first. | `oauth/authorize.ts` | The sealed request carries a nonce spent on the first decision; a second one shows "This form expired". |
| C6 | low | Codes were purged five minutes after issue, ending reuse detection early; the DCR purge also removed apps that had been approved once, after their devices were purged. | `storage/src/oauth.ts` purge | Codes stay until the dead-retention cutoff; consent marks the client used, and only never-approved DCR apps are purged after 24 hours. |
| C7 | low | `state` with spaces was refused (RFC 6749 allows %x20-7E); a public client sending HTTP Basic with an empty secret got `invalid_client` (RFC 6749 §2.3.1 allows it). | `packages/auth/src/oauth/request.ts` | Both accepted; Basic with an empty secret counts as `none` and only for clients registered as public. |
| CQ | low | CodeQL: polynomial regular expressions on uncontrolled input when splitting redirect and client addresses. | `auth/src/oauth/redirect-uri.ts`, `client-id.ts` | Index-based splitting and linear character checks; a test runs 512-character adversarial inputs. |

## Decided by the owner

- OAuth is off unless `MB_OAUTH=true` (decision 5, `docs/pending-decisions/phase-5.md`): as first built it switched on by
  itself on every server with a sign-in provider, so an upgrade would have exposed the new endpoints and let any public
  client host ask members for consent.

## Documented, not changed

- **S4.** For 30 seconds after a refresh, anyone holding the old refresh token and the public client id receives the same
  new pair, without an audit row. That is the price of tolerating real clients' concurrent refreshes (T42).
- **S6.** On `serve` the private-address check of the client-metadata fetch resolves the name separately from the fetch
  (DNS rebinding), as the identity fetch of Phase 4 does. The target must answer https with a valid certificate for the
  attacker's name and a JSON document naming the exact client id, and nothing of the answer is shown. T41.
- **S8.** The consent page describes the grant as it is at consent time; tokens follow the live grant, so widening a grant
  later widens every connected app (owner decision 3: the grant is the one place where access is set).
- **C8.** Without the host allow-list, any public host can be a client; a local program can claim a well-known client id
  with a loopback redirect, because public clients cannot be authenticated. The consent page shows where the person will
  return. T46.
- A second consent for the same app and workspace replaces the person's earlier device of that app (by design: one device
  per app and workspace).

## Checked and sound

PKCE S256 mandatory and compared in constant time; codes single use, five minutes, bound to client, redirect address and
resource, reuse revokes the device; refresh tokens bound to the client, rotated in one guarded batch, replay after the
grace revokes the family (reproduced); the guards of consent, redemption and rotation read the state before their own
writes on both SQLite and D1, and two concurrent calls never both succeed; access tokens go through the same grant, user
and workspace joins as device tokens (never wider than the live grant, bound to one workspace); every revocation path of
device tokens (revoke, grant or workspace deletion, erasure, disabling a person or an app) ends OAuth devices; the sealed
consent request is bound to the session (a swap is refused, reproduced) and re-checked on POST with CSRF; cross-origin
POSTs to `/oauth/authorize` refused; no redirect before the client and address are verified; query parameters appended
correctly to addresses with a query and to custom schemes; CORS and the Origin exemption limited to the metadata, token,
revocation and registration paths, without cookies; the consent page's `form-action` addition takes only a normalised
origin, a loopback origin or a scheme; client secrets hashed and compared in constant time; counters keyed with an HMAC
of the address; OAuth entirely off without a sign-in provider; no token, code, verifier, secret, redirect address or
fetched document in logs, audit rows, errors or exports.
