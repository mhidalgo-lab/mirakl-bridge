# OWASP ASVS 5.0 level 2 mapping

Every requirement of levels 1 and 2 of the OWASP Application Security Verification Standard (ASVS) 5.0.0, mapped to
this repository. Checked 2026-12-23 (task P9-06) by reading the code and documents named in each row. It is a
self-assessment, not an independent verification or a certification.

**Source and licence.** ASVS 5.0.0, tag `v5.0.0_release` of <https://github.com/OWASP/ASVS> (commit
`5cf9b032440be53ce345ab3c130fda46ba1ce7a2`), file
`5.0/docs_en/OWASP_Application_Security_Verification_Standard_5.0.0_en.flat.json`. Copyright the OWASP Foundation,
licensed [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The requirement column is our own short
paraphrase, keyed by the ASVS id; read the standard for the wording. This document is shared under the same licence.

**Subject.** The team server (`mirakl-bridge serve` and the Cloudflare Worker), its admin panel, sign-in and OAuth
authorization server, and the local stdio server where a requirement applies to it. What the operator runs in front of
it (reverse proxy, Cloudflare zone, identity provider) is named where a row depends on it.

**Statuses.** Met: the code or document at the path does it. Partly or Not met: the row names a task or an accepted
risk. N/A: the reason is given. A path is evidence of where to look, not a proof; tests sit beside each package.

## Summary

| Level | Met | Partly | Not met | N/A | Total |
|---|---|---|---|---|---|
| 1 | 50 | 5 | 0 | 15 | 70 |
| 2 | 114 | 18 | 0 | 51 | 183 |
| 1 and 2 | 164 | 23 | 0 | 66 | 253 |

## V1 Encoding and Sanitization

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V1.1.1 | 2 | Decode input once, into one canonical form, before use | Met | URL and body parsing by the platform `URL`/`URLSearchParams`, then schema checks: `packages/http-app/src/app.ts`, `packages/core/src/tool.ts` |
| V1.1.2 | 2 | Encode or escape as the last step, by the interpreter that consumes it | Met | JSX escapes at render: `packages/admin-ui/src`; SQL binds values: `packages/storage/src/sql-storage.ts`; upstream text is enveloped on output: `packages/core/src/output` |
| V1.2.1 | 1 | Output encoding fits the HTML or XML context | Met | Hono JSX escaping in `packages/admin-ui/src`; views use `textContent`: `packages/core/views/runtime.js`; CSV cells are neutralised: `packages/http-app/src/panel/screens/audit.ts` |
| V1.2.2 | 1 | Untrusted data in URLs is encoded and only safe schemes are used | Met | `packages/core/src/mirakl/client.ts`, `packages/admin-ui/src/href.ts` |
| V1.2.3 | 1 | No JavaScript or JSON built by concatenation | Met | `JSON.stringify` and JSX only: `packages/http-app/src/app.ts`, `packages/admin-ui/src` |
| V1.2.4 | 1 | Database queries are parameterised | Met | Placeholders everywhere; interpolated parts are our own column lists: `packages/storage/src/sql-storage.ts`, `packages/storage/src/oauth.ts` |
| V1.2.5 | 1 | No OS command injection | Met | One use of a child process, absolute path, argument list, no shell: `apps/cli/src/keychain/runner.ts` |
| V1.2.6 | 2 | LDAP injection | N/A | No LDAP. |
| V1.2.7 | 2 | XPath injection | N/A | No XPath. |
| V1.2.8 | 2 | LaTeX injection | N/A | No LaTeX. |
| V1.2.9 | 2 | Escape input placed in regular expressions | N/A | No regular expression is built from input (no `new RegExp` in `src`). |
| V1.3.1 | 1 | Sanitise HTML from rich-text editors | N/A | No HTML input. |
| V1.3.2 | 1 | No eval or dynamic code execution | Met | No `eval` or `Function` in `src`; the panel CSP forbids it: `packages/http-app/src/panel/http.ts` |
| V1.3.3 | 2 | Data for a dangerous context is restricted to safe characters and length | Met | Client names are cleaned and ids are pattern-checked: `packages/auth/src/oauth`, `packages/core/src/tool.ts` |
| V1.3.4 | 2 | Sanitise user SVG | N/A | No SVG input. |
| V1.3.5 | 2 | Sanitise user Markdown, CSS, templates | N/A | No such input is rendered. |
| V1.3.6 | 2 | SSRF: allow-list protocol, host and port of outbound requests | Partly | Outbound calls go to fixed or configured hosts, except the client-metadata fetch: any public https host unless `MB_OAUTH_CLIENT_HOSTS` is set. Accepted risk A8: `packages/core/src/outbound.ts`, `packages/auth/src/identity/http.ts`, `packages/auth/src/oauth/client-fetch.ts`, `packages/http-app/src/admin/instances.ts`, `apps/cli/src/serve/dns-fetch.ts` |
| V1.3.7 | 2 | No templates built from input | Met | Compiled JSX only: `packages/admin-ui/src` |
| V1.3.8 | 2 | JNDI injection | N/A | No Java. |
| V1.3.9 | 2 | memcache injection | N/A | No memcache. |
| V1.3.10 | 2 | Format string injection | N/A | No format-string interpreter. |
| V1.3.11 | 2 | SMTP or IMAP injection | N/A | The server sends no mail. |
| V1.4.1 | 2 | Memory-safe string and pointer handling | N/A | TypeScript on a managed runtime; no native code of our own. |
| V1.4.2 | 2 | Integer range and sign validation | Met | Bounded integers in schemas and settings: `packages/http-app/src/admin/schemas.ts`, `apps/worker/src/env.ts`, `apps/cli/src/serve/env.ts` |
| V1.4.3 | 2 | Release memory, no dangling pointers | N/A | Garbage-collected runtime. |
| V1.5.1 | 1 | Restrictive XML parser | N/A | No XML is parsed. |
| V1.5.2 | 2 | Safe deserialisation of untrusted data | Met | `JSON.parse` followed by strict schemas; YAML only of the operator's own files with a safe parser: `packages/http-app/src/admin/schemas.ts`, `packages/auth/src/config-file.ts` |

## V2 Validation and Business Logic

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V2.1.1 | 1 | Input validation rules are documented | Met | `docs/reference/tools.md`, `docs/dev/tool-conventions.md` |
| V2.1.2 | 2 | Consistency rules across related fields are documented | Met | Listed in `docs/reference/input-rules.md`, with two tests that compare parts of it with the code. A date range that ends before it starts is refused before any request |
| V2.1.3 | 2 | Business limits are documented, per user and global | Met | Rate limits and quotas `docs/guide/self-hosting.md`, `docs/adr/0028-grant-quotas.md`; write limits `docs/adr/0024-opt-in-writes.md` |
| V2.2.1 | 1 | Input is validated against business expectations | Met | `packages/core/src/tool.ts`, `packages/core/src/registry.ts`, `packages/http-app/src/admin/schemas.ts` |
| V2.2.2 | 1 | Validation is enforced on the server | Met | Every check is server-side: `packages/core/src/registry.ts`, `packages/http-app/src/admin/api.ts` |
| V2.2.3 | 2 | Combinations of related inputs are checked | Met | Tool handlers check ranges and combinations: `packages/core/src/tools` (for example `refuseReversedRanges` in `common.ts`, tested by `packages/core/test/date-ranges.test.ts`); admin operations check role and mode combinations: `packages/http-app/src/admin/workspaces.ts` |
| V2.3.1 | 1 | Business flows cannot be run out of order or skip steps | Met | Sign-in state, single-use codes, write approval before execution: `packages/http-app/src/panel/routes.ts`, `packages/storage/src/oauth.ts`, `packages/core/src/writes/runner.ts` |
| V2.3.2 | 2 | Documented business limits are enforced | Met | `packages/http-app/src/quotas.ts`, `packages/core/src/writes/runner.ts`, `packages/storage/src/limits.ts` |
| V2.3.3 | 2 | A business operation succeeds entirely or not at all | Met | Mutation and audit row in one transaction: `packages/storage/src/sql-storage.ts` |
| V2.3.4 | 2 | Limited resources cannot be double-booked | Met | Conditional updates, leases and counters in the database: `packages/storage/src/limits.ts`, `packages/storage/src/pending-writes.ts` |
| V2.4.1 | 2 | Anti-automation against excessive calls | Met | Per-device, per-person, per-address limits and quotas: `packages/http-app/src/mcp.ts`, `packages/http-app/src/admin/api.ts`, `packages/http-app/src/oauth/limits.ts`, `apps/worker/src/edge.ts` |

## V3 Web Frontend Security

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V3.2.1 | 1 | Browsers cannot render a response in the wrong context | Met | `nosniff`, closed CSP and exact content types on every response: `packages/http-app/src/security.ts`, `apps/worker/src/headers.ts` |
| V3.2.2 | 1 | Text is rendered as text, not HTML | Met | `packages/admin-ui/src`, `packages/core/views/runtime.js` |
| V3.3.1 | 1 | Cookies are `Secure`, with `__Host-` or `__Secure-` | Met | `__Host-` cookies, `Secure` on https: `packages/http-app/src/panel/http.ts` |
| V3.3.2 | 2 | `SameSite` set for each cookie's purpose | Met | `Lax` (the sign-in return is a cross-site GET): `packages/http-app/src/panel/http.ts` |
| V3.3.3 | 2 | `__Host-` prefix unless shared with other hosts | Met | `packages/http-app/src/panel/http.ts` |
| V3.3.4 | 2 | Cookies not read by scripts are `HttpOnly`, and not sent elsewhere | Met | `packages/http-app/src/panel/http.ts` |
| V3.4.1 | 1 | HSTS on all responses, at least one year | Met | When the public URL is https; the Worker's and the Node adapter's own answers always: `packages/http-app/src/security.ts`, `apps/worker/src/headers.ts`, `apps/cli/src/serve/node-http.ts` |
| V3.4.2 | 1 | CORS origin is fixed or validated; `*` only for non-sensitive answers | Partly | `*` only on OAuth metadata, token, revoke and register, never with cookies; token answers are sensitive. Accepted risk A1: `packages/http-app/src/oauth/http.ts` |
| V3.4.3 | 2 | A CSP with at least `object-src 'none'`, `base-uri 'none'`, allow-list or nonces | Met | `default-src 'none'` (covers objects) everywhere; panel and bootstrap pages add their own: `packages/http-app/src/security.ts`, `packages/http-app/src/panel/http.ts`, `packages/http-app/src/admin/bootstrap-link.ts` |
| V3.4.4 | 2 | `X-Content-Type-Options: nosniff` everywhere | Met | `packages/http-app/src/security.ts`, `apps/worker/src/headers.ts`, `apps/cli/src/serve/node-http.ts` |
| V3.4.5 | 2 | A referrer policy that leaks nothing | Met | `no-referrer`, panel `same-origin`: `packages/http-app/src/security.ts`, `packages/http-app/src/panel/http.ts`, `apps/worker/src/headers.ts` |
| V3.4.6 | 2 | `frame-ancestors` on every response | Met | `packages/http-app/src/security.ts`, `apps/worker/src/headers.ts`, `apps/cli/src/serve/node-http.ts` (fixed in P9-06) |
| V3.5.1 | 1 | Cross-origin requests to sensitive functions are refused without relying on preflight | Met | CSRF token on panel posts; bearer tokens elsewhere; Origin check: `packages/http-app/src/panel/middleware.ts`, `packages/http-app/src/security.ts` |
| V3.5.2 | 1 | If preflight is relied on, no way around it | N/A | The server does not rely on preflight. |
| V3.5.3 | 1 | Sensitive functions use unsafe HTTP methods | Met | Changes are POST/PATCH/DELETE; sign-out is POST with CSRF: `packages/http-app/src/panel/routes.ts`, `packages/http-app/src/admin/api.ts` |
| V3.5.4 | 2 | Separate applications on separate hostnames | Met | One application, one origin: `docs/guide/self-hosting.md` |
| V3.5.5 | 2 | `postMessage` messages are checked for origin and shape | Met | The host origin is unknown in the sandbox; the view accepts only its parent window and well-formed messages: `packages/core/views/runtime.js` |
| V3.7.1 | 2 | Only supported client technologies | Met | HTML, CSS and a little standard JavaScript: `packages/admin-ui/src` |
| V3.7.2 | 2 | Redirects to other hosts only to allow-listed destinations | Met | Return paths are local (`safeReturn`); OAuth redirects match registered URIs exactly: `packages/http-app/src/panel/http.ts`, `packages/http-app/src/oauth/authorize.ts` |

## V4 API and Web Service

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V4.1.1 | 1 | `Content-Type` matches the body, with charset where the type needs it | Met | `packages/http-app/src/http.ts`, `packages/http-app/src/admin/api.ts` |
| V4.1.2 | 2 | Only browser pages redirect http to https; APIs do not | Met | The Worker refuses http. `serve` refuses what a trusted proxy marks http, without redirecting (ADR-0038). The guide's proxy examples redirect browser pages only: `apps/cli/src/serve/client-address.ts`, `packages/http-app/src/app.ts`, `docs/guide/self-hosting.md` |
| V4.1.3 | 2 | Headers set by intermediaries cannot be spoofed by users | Met | `X-Forwarded-For` only from trusted proxies; `CF-Connecting-IP` is Cloudflare's: `apps/cli/src/serve/client-address.ts`, `apps/worker/src/edge.ts` |
| V4.2.1 | 2 | Message boundaries are determined correctly (request smuggling) | Met | Node's and Cloudflare's HTTP parsers; no own framing: `apps/cli/src/serve/node-http.ts` |
| V4.3.1 | 2 | GraphQL cost limits | N/A | No GraphQL. |
| V4.3.2 | 2 | GraphQL introspection off | N/A | No GraphQL. |
| V4.4.1 | 1 | WSS only | N/A | No WebSockets. |
| V4.4.2 | 2 | WebSocket Origin check | N/A | No WebSockets. |
| V4.4.3 | 2 | WebSocket session tokens | N/A | No WebSockets. |
| V4.4.4 | 2 | WebSocket tokens obtained over HTTPS | N/A | No WebSockets. |

## V5 File Handling

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V5.1.1 | 2 | Permitted file types and sizes are documented | Met | The only file input is `admin config import`, a CLI command: `docs/guide/self-hosting.md`, `packages/http-app/src/config-transfer/format.ts` |
| V5.2.1 | 1 | Files are size-limited | Met | Size is checked before reading: `apps/cli/src/admin/config-transfer.ts`, `packages/http-app/src/config-transfer/format.ts` |
| V5.2.2 | 1 | File type and content are checked | Met | The file must parse as our versioned format: `packages/http-app/src/config-transfer/format.ts` |
| V5.2.3 | 2 | Zip bomb limits | N/A | No archives are accepted. |
| V5.3.1 | 1 | Uploaded files are never executed | N/A | No files are stored in a served folder. |
| V5.3.2 | 1 | No user-controlled server file paths | N/A | No request names a file; CLI paths are the operator's own. |
| V5.4.1 | 2 | Served file names are chosen by the server | Met | `audit-<date>.csv`: `packages/http-app/src/panel/screens/audit.ts` |
| V5.4.2 | 2 | Served file names are encoded safely | Met | Server-generated name: `packages/http-app/src/panel/screens/audit.ts` |
| V5.4.3 | 2 | Antivirus scan of untrusted files | N/A | No file is stored and served again. |

## V6 Authentication

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V6.1.1 | 1 | Anti-automation and lockout behaviour is documented | Met | `docs/guide/self-hosting.md`, `docs/guide/admin-panel.md` |
| V6.1.2 | 2 | Context-specific words banned from passwords | N/A | The server has no passwords (ADR-0022). |
| V6.1.3 | 2 | All authentication pathways and their strength are documented | Met | One table of pathways, strength and lifetimes: `docs/guide/admin-panel.md` |
| V6.2.1 | 1 | Minimum password length | N/A | No passwords; people sign in at an identity provider. |
| V6.2.2 | 1 | Users can change passwords | N/A | No passwords. |
| V6.2.3 | 1 | Password change asks for the current one | N/A | No passwords. |
| V6.2.4 | 1 | Check against common passwords | N/A | No passwords. |
| V6.2.5 | 1 | No composition rules | N/A | No passwords. |
| V6.2.6 | 1 | Password fields are masked | N/A | No user passwords (secret inputs for Mirakl keys are masked anyway: `packages/admin-ui/src/screens/resources.tsx`). |
| V6.2.7 | 1 | Paste and password managers allowed | N/A | No passwords. |
| V6.2.8 | 1 | Password verified as received | N/A | No passwords. |
| V6.2.9 | 2 | At least 64 characters allowed | N/A | No passwords. |
| V6.2.10 | 2 | No forced rotation | N/A | No passwords. |
| V6.2.11 | 2 | Context word list is used | N/A | No passwords. |
| V6.2.12 | 2 | Check against breached passwords | N/A | No passwords. |
| V6.3.1 | 1 | Controls against credential stuffing and brute force | Met | Failed sign-ins are counted per address (public IPv6 by /64; private addresses one by one for admin and panel); tokens are 256-bit: `packages/http-app/src/mcp.ts`, `packages/http-app/src/admin/api.ts`, `packages/http-app/src/security.ts` |
| V6.3.2 | 1 | No default accounts | Met | The first owner is made with a one-time code or by the host operator: `packages/http-app/src/admin/bootstrap.ts` |
| V6.3.3 | 2 | Multi-factor authentication to use the application | Partly | Delegated to the identity provider. `MB_LOGIN_REQUIRE_AMR` / `ACR` can require it, off by default; a single factor is otherwise assumed: `packages/auth/src/identity/assurance.ts`, `docs/guide/admin-panel.md`. Accepted risk, ADR-0039 |
| V6.3.4 | 2 | No undocumented pathways; same strength everywhere | Partly | Every pathway and its strength is documented. Re-authentication still differs by provider unless `MB_REAUTH_REQUIRE_PROOF` is on (owner decision, ADR-0039): `docs/guide/admin-panel.md` |
| V6.4.1 | 1 | Activation codes are random and short-lived | Met | Setup and bootstrap codes: `packages/http-app/src/admin/bootstrap.ts`, `packages/http-app/src/admin/bootstrap-link.ts` |
| V6.4.2 | 1 | No password hints or secret questions | N/A | No passwords. |
| V6.4.3 | 2 | Secure password reset | N/A | No passwords. |
| V6.4.4 | 2 | Identity proofing when a factor is lost | N/A | Factors belong to the identity provider. |
| V6.5.1 | 2 | One-time codes work once | N/A | No lookup secrets, OTP or out-of-band codes of our own. |
| V6.5.2 | 2 | Low-entropy secrets are hashed with salt | N/A | None stored. |
| V6.5.3 | 2 | OTP seeds from a CSPRNG | N/A | None. |
| V6.5.4 | 2 | At least 20 bits of entropy | N/A | None. |
| V6.5.5 | 2 | Codes have a lifetime | N/A | None. |
| V6.6.1 | 2 | Restrictions on SMS or phone OTP | N/A | Not offered. |
| V6.6.2 | 2 | Out-of-band codes bound to the request | N/A | Not offered. |
| V6.6.3 | 2 | Rate limit out-of-band codes | N/A | Not offered. |
| V6.8.1 | 2 | One identity provider cannot spoof a user of another | Partly | A bound identity is `(provider, subject)`; the first binding trusts a verified email from any enabled provider. Accepted risk, ADR-0039: `packages/auth/src/identity/policy.ts`, `docs/guide/admin-panel.md` |
| V6.8.2 | 2 | Assertion signatures are always validated | Met | ID tokens and Access assertions: `packages/auth/src/identity/jwt.ts` |
| V6.8.3 | 2 | SAML replay protection | N/A | No SAML. |
| V6.8.4 | 2 | Required authentication strength or recency is verified from the IdP | Met | Recency from `auth_time` or the Access login time, strength from `amr` / `acr` when required; what is assumed without them is documented: `packages/auth/src/identity/assurance.ts`, `packages/http-app/src/panel/routes.ts` |

## V7 Session Management

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V7.1.1 | 2 | Idle and absolute session lifetimes are documented | Met | Defaults, bounds and the reason for them: `docs/guide/admin-panel.md` |
| V7.1.2 | 2 | Concurrent session limit and behaviour are documented | Met | 20 per person, the oldest ends: `docs/guide/admin-panel.md` |
| V7.1.3 | 2 | Federated session lifetime and termination are documented and coordinated | Met | Panel and provider sessions, no single logout, ending every session: `docs/guide/admin-panel.md` |
| V7.2.1 | 1 | Session tokens are verified on the server | Met | `packages/auth/src/identity/session.ts` |
| V7.2.2 | 1 | Sessions use generated tokens, not static API keys | Partly | Panel sessions use generated tokens; the admin API and MCP also accept long-lived bearer tokens. Accepted risk A9: `packages/auth/src/identity/session.ts`, `packages/auth/src/tokens.ts` |
| V7.2.3 | 1 | Reference tokens have at least 128 bits from a CSPRNG | Met | 32 random bytes, stored hashed: `packages/auth/src/identity/session.ts` |
| V7.2.4 | 1 | A new token at each sign-in; the old one ends | Met | `packages/auth/src/identity/session.ts`, `packages/http-app/src/panel/routes.ts` |
| V7.3.1 | 2 | Inactivity timeout | Met | 30 minutes by default: `packages/auth/src/identity/session.ts` |
| V7.3.2 | 2 | Absolute lifetime | Met | 12 hours by default: `packages/auth/src/identity/session.ts` |
| V7.4.1 | 1 | A terminated session cannot be used | Met | The row is deleted or refused: `packages/auth/src/identity/session.ts` |
| V7.4.2 | 1 | Disabling or deleting an account ends its sessions | Met | `packages/storage/src/sql-storage.ts`, `packages/http-app/src/admin/users.ts` |
| V7.4.3 | 2 | Offer to end other sessions after a factor change | N/A | Factors belong to the identity provider; unbinding ends all sessions. |
| V7.4.4 | 2 | Logout is visible on every authenticated page | Met | The layout, the consent page and error pages shown to a signed-in person: `packages/admin-ui/src`, `packages/http-app/src/panel/middleware.ts` |
| V7.4.5 | 2 | Administrators can end sessions of one user or of all | Met | Per user, and every session at once (owner): `packages/http-app/src/admin/users.ts` |
| V7.5.1 | 2 | Re-authentication before changing sensitive account attributes | Partly | A recent sign-in is required; Access needs a new Access login. GitHub, and Google without `auth_time`, still count a silent round trip unless `MB_REAUTH_REQUIRE_PROOF` is on (owner decision, ADR-0039): `packages/http-app/src/panel/routes.ts` |
| V7.5.2 | 2 | Users see and end their sessions after authenticating again | Partly | They see and end them; no re-authentication, on purpose. Accepted risk A2: `packages/http-app/src/panel/screens/account.ts` |
| V7.6.1 | 2 | Session lifetime between RP and IdP behaves as documented | Met | Documented and tested: `docs/guide/admin-panel.md`, `packages/http-app/test/panel-assurance.test.ts` |
| V7.6.2 | 2 | No new session without user consent or action | Met | Another site cannot start a sign-in; a browser without `Sec-Fetch-Site` is allowed, documented in ADR-0039: `packages/http-app/src/panel/routes.ts` |

## V8 Authorization

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V8.1.1 | 1 | Function and data access rules are documented | Met | `docs/adr/0006-operator-and-seller-roles.md`, `docs/guide/admin-panel.md` |
| V8.1.2 | 2 | Field-level rules are documented | Met | Customer-data and accounting switches: `docs/security/data-protection.md` |
| V8.2.1 | 1 | Function access requires permission | Met | `packages/http-app/src/admin/api.ts`, `packages/http-app/src/panel/middleware.ts`, `packages/auth/src/resolver.ts` |
| V8.2.2 | 1 | Data access requires permission on the item (IDOR) | Met | Grants, workspace binding and shop lists: `packages/auth/src/resolver.ts`, `scripts/check-shop-scope.ts` |
| V8.2.3 | 2 | Field access requires permission | Met | Customer fields and accounting documents are removed without both switches: `packages/core/src/output`, `packages/core/src/tools` |
| V8.3.1 | 1 | Authorization is enforced on the server | Met | `packages/auth/src/resolver.ts` |
| V8.4.1 | 2 | Tenants cannot affect each other | Met | Every query is scoped to the workspace and person: `packages/auth/src/resolver.ts`, `packages/storage/src/sql-storage.ts` |

## V9 Self-contained Tokens

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V9.1.1 | 1 | Signature checked before a self-contained token is trusted | Met | `packages/auth/src/identity/jwt.ts` |
| V9.1.2 | 1 | Algorithm allow-list | Met | Asymmetric algorithms only: `packages/auth/src/identity/jwt.ts` |
| V9.1.3 | 1 | Keys come from configured issuers only | Met | `packages/auth/src/identity/jwt.ts`, `packages/auth/src/identity/oidc.ts` |
| V9.2.1 | 1 | Validity time is enforced | Met | `exp` required, 60 s skew: `packages/auth/src/identity/jwt.ts` |
| V9.2.2 | 2 | Token type and purpose are checked | Met | ID token or Access assertion, each with its own checks: `packages/auth/src/identity/jwt.ts` |
| V9.2.3 | 2 | Audience is checked | Met | Exact `aud` and `azp`: `packages/auth/src/identity/jwt.ts` |
| V9.2.4 | 2 | Audience restriction when one key serves several audiences | N/A | The server issues no self-contained tokens. |

## V10 OAuth and OIDC

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V10.1.1 | 2 | Tokens go only to components that need them | Met | The MCP SDK never sees the `Authorization` header: `packages/http-app/src/mcp.ts` |
| V10.1.2 | 2 | The client accepts codes and ID tokens only from its own flow | Met | `state`, `nonce`, PKCE bound to a sealed cookie: `packages/auth/src/identity/signin-state.ts`, `packages/http-app/src/panel/routes.ts` |
| V10.2.1 | 2 | CSRF protection of the code flow | Met | `packages/auth/src/identity/signin-state.ts` |
| V10.2.2 | 2 | Mix-up defence with several authorization servers | Met | Per-provider callback path and `iss` check: `packages/http-app/src/panel/routes.ts`, `packages/auth/src/identity/oidc.ts` |
| V10.3.1 | 2 | The resource server accepts only tokens meant for it | Met | Opaque tokens looked up here and bound to a workspace: `packages/http-app/src/mcp.ts`, `packages/storage/src/oauth.ts` |
| V10.3.2 | 2 | Authorization follows the delegated authorization in the token | Met | Grant and write scope of the device: `packages/http-app/src/mcp.ts`, `packages/auth/src/resolver.ts` |
| V10.3.3 | 2 | The user is identified from data that cannot be reassigned | Met | Our own user id: `packages/storage/src/oauth.ts` |
| V10.3.4 | 2 | The resource server checks authentication strength | N/A | It requires none. |
| V10.4.1 | 1 | Redirect URIs match exactly against registered ones | Partly | Exact match, except that a loopback redirect may use any port (RFC 8252). Accepted risk A6: `packages/http-app/src/oauth/authorize.ts`, `packages/auth/src/oauth` |
| V10.4.2 | 1 | A code works once; reuse revokes what it issued | Met | `packages/storage/src/oauth.ts`, `packages/http-app/src/oauth/token.ts` |
| V10.4.3 | 1 | Codes are short-lived | Met | 5 minutes: `packages/auth/src/oauth/tokens.ts` |
| V10.4.4 | 1 | A client gets only the grants it needs | Met | `authorization_code` and `refresh_token` only: `packages/http-app/src/oauth/token.ts` |
| V10.4.5 | 1 | Refresh token replay is mitigated | Partly | Rotation, device revoked on replay; within 30 seconds a rotated token gets the same new pair and nothing is revoked. Accepted risk A5: `packages/http-app/src/oauth/token.ts`, `packages/storage/src/oauth.ts` |
| V10.4.6 | 2 | PKCE is required | Met | S256: `packages/http-app/src/oauth/authorize.ts`, `packages/http-app/src/oauth/token.ts` |
| V10.4.7 | 2 | Unauthenticated dynamic registration is mitigated | Met | Off by default, capped, consent says "not verified": `packages/http-app/src/oauth/register.ts`, `packages/http-app/src/oauth/authorize.ts` |
| V10.4.8 | 2 | Refresh tokens have an absolute expiry | Met | The device's 90 days cap rotation: `packages/auth/src/oauth/tokens.ts`, `packages/storage/src/oauth.ts` |
| V10.4.9 | 2 | The user can revoke tokens in the server's UI | Met | `packages/http-app/src/panel/screens/account.ts` |
| V10.4.10 | 2 | Confidential clients authenticate on back-channel calls | Met | `packages/http-app/src/oauth/clients.ts`, `packages/http-app/src/oauth/token.ts` |
| V10.4.11 | 2 | Clients get only the required scopes | Met | Write scope only when asked and ticked: `packages/http-app/src/oauth/authorize.ts` |
| V10.5.1 | 2 | ID token replay is mitigated | Met | `nonce`: `packages/auth/src/identity/jwt.ts` |
| V10.5.2 | 2 | The user is identified by a claim that is not reassigned | Met | `sub` (with the issuer): `packages/auth/src/identity/oidc.ts` |
| V10.5.3 | 2 | Discovery metadata cannot impersonate another issuer | Met | Exact issuer match: `packages/auth/src/identity/oidc.ts` |
| V10.5.4 | 2 | `aud` equals the client id | Met | `packages/auth/src/identity/jwt.ts` |
| V10.5.5 | 2 | Back-channel logout defences | N/A | Back-channel logout is not implemented. |
| V10.6.1 | 2 | OpenID Provider response modes | N/A | The server is not an OpenID Provider. |
| V10.6.2 | 2 | OpenID Provider forced logout | N/A | The server is not an OpenID Provider. |
| V10.7.1 | 2 | The user consents to each authorization request | Met | `packages/http-app/src/oauth/authorize.ts` |
| V10.7.2 | 2 | Consent shows what, which app and for how long | Met | Lifetime added in P9-06: `packages/admin-ui/src/screens/oauth.tsx` |
| V10.7.3 | 2 | Consents can be reviewed and revoked | Partly | Consents are listed and revoked in the account page; they cannot be modified. Accepted risk A7: `packages/http-app/src/panel/screens/account.ts` |

## V11 Cryptography

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V11.1.1 | 2 | Written key management policy and lifecycle (NIST SP 800-57) | Met | Lifecycle per key and secret: `docs/security/cryptography.md` (section 14). Rotation periods of operator-held keys are recommendations; the software enforces none |
| V11.1.2 | 2 | Cryptographic inventory | Met | `docs/security/cryptography.md` |
| V11.2.1 | 2 | Validated implementations | Met | Web Crypto and `jose`: `packages/auth/src/seal.ts`, `packages/auth/src/identity/jwt.ts` |
| V11.2.2 | 2 | Crypto agility | Partly | Records are versioned and keys rotate; algorithms are fixed in code. Accepted risk A3: `packages/auth/src/seal.ts` |
| V11.2.3 | 2 | At least 128 bits of security | Met | AES-256-GCM, SHA-256: `docs/security/cryptography.md` |
| V11.3.1 | 1 | No insecure modes or padding | Met | `packages/auth/src/seal.ts` |
| V11.3.2 | 1 | Approved ciphers and modes | Met | AES-GCM: `packages/auth/src/seal.ts` |
| V11.3.3 | 2 | Encrypted data is authenticated | Met | GCM with associated data: `packages/auth/src/seal.ts`, `packages/auth/src/aad.ts` |
| V11.4.1 | 1 | Approved hash functions | Met | SHA-256: `packages/auth/src/tokens.ts`, `docs/security/cryptography.md` |
| V11.4.2 | 2 | Password storage with a slow KDF | N/A | No passwords are stored. |
| V11.4.3 | 2 | Collision-resistant hashes with adequate length | Met | SHA-256: `packages/auth/src/tokens.ts` |
| V11.4.4 | 2 | Keys from passphrases use a KDF with stretching | Met | PBKDF2-SHA-256, 600 000 iterations (export file): `packages/auth/src/config-file.ts` |
| V11.5.1 | 2 | Unguessable values come from a CSPRNG with 128 bits | Met | `packages/auth/src/tokens.ts`, `packages/storage/src/ids.ts`. MCP task ids are UUIDs (122 bits); a task is readable only by its owner, so no id has to be secret: `packages/http-app/src/tasks.ts` |
| V11.6.1 | 2 | Approved algorithms for keys and signatures | Met | `docs/security/cryptography.md` |

## V12 Secure Communication

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V12.1.1 | 1 | Only TLS 1.2 and 1.3 | Met | A deployment setting. The guide requires TLS 1.2 and 1.3 (the nginx and Caddy examples refused 1.1 when tried) and the Cloudflare zone's minimum of 1.2 for a custom domain: `docs/guide/self-hosting.md`, `docs/guide/cloudflare.md` |
| V12.1.2 | 2 | Only recommended cipher suites | Partly | The proxy examples offer only forward-secret AEAD suites. Cloudflare's default list has older ones; narrowing it needs a paid add-on: `docs/guide/self-hosting.md`, `docs/guide/cloudflare.md` |
| V12.1.3 | 2 | mTLS client certificate validation | N/A | No mTLS. |
| V12.2.1 | 1 | TLS for all client traffic, no fallback | Partly | The Worker refuses http; `serve` refuses it when a trusted proxy says so (ADR-0038). Without `MB_TRUSTED_PROXIES` or the header it cannot tell, and an http `MB_PUBLIC_URL` only warns: `packages/http-app/src/app.ts`, `apps/cli/src/serve/index.ts` |
| V12.2.2 | 1 | Publicly trusted certificates | Met | Cloudflare's, or the proxy's (the guide's Caddy example uses a public CA): `docs/guide/self-hosting.md` |
| V12.3.1 | 2 | Encryption on every inbound and outbound connection | Partly | Outbound is https (loopback excepted). Proxy to `serve` is plain http: the guide requires loopback, one host or an encrypted network, and the server does not enforce it: `packages/core/src/outbound.ts`, `docs/guide/self-hosting.md` |
| V12.3.2 | 2 | TLS clients validate certificates | Met | Platform `fetch` defaults, never disabled: `packages/core/src/outbound.ts` |
| V12.3.3 | 2 | TLS between internal HTTP services | Partly | Only proxy to `serve`, as above: `docs/guide/self-hosting.md` |
| V12.3.4 | 2 | Trusted certificates between internal services | N/A | No internal TLS. |

## V13 Configuration

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V13.1.1 | 2 | Communication needs are documented | Met | `docs/ARCHITECTURE.md`, `docs/guide/self-hosting.md` |
| V13.2.1 | 2 | Authentication between backend components | Partly | Backend calls are to Mirakl (API key or OAuth client credentials) and to the optional telemetry collector (`MB_OTEL`, static `MB_OTEL_HEADERS` if set). Accepted risk A10: `packages/core/src/telemetry`, `docs/guide/self-hosting.md` |
| V13.2.2 | 2 | Components run with least privilege | Met | Non-root, read-only image: `docker/Dockerfile` |
| V13.2.3 | 2 | No default service credentials | Met | `packages/http-app/src/admin/bootstrap.ts`, `apps/cli/src/serve/env.ts` |
| V13.2.4 | 2 | Allow-list of outbound destinations | Partly | Allow-list for Mirakl and identity hosts; the client-metadata fetch is open unless `MB_OAUTH_CLIENT_HOSTS` is set. Accepted risk A8: `packages/core/src/outbound.ts`, `packages/auth/src/oauth/client-fetch.ts` |
| V13.2.5 | 2 | The server is configured with that allow-list | Partly | Same as 13.2.4. Accepted risk A8: `packages/core/src/outbound.ts`, `packages/auth/src/oauth/client-fetch.ts` |
| V13.3.1 | 2 | Secrets management solution | Partly | Master key and client secrets come from the environment or Worker secrets; no vault. Accepted risk A4: `docs/guide/self-hosting.md`, `docs/security/cryptography.md` |
| V13.3.2 | 2 | Least privilege for secrets | Met | Only the server process reads them; no API returns them: `packages/http-app/src/admin/credentials.ts` |
| V13.4.1 | 1 | No source control metadata deployed | Met | `.dockerignore`, `apps/cli/package.json` |
| V13.4.2 | 2 | No debug modes in production | Met | Test settings are refused without `MB_TEST_MODE`, which warns and only allows loopback endpoints: `apps/cli/src/serve/env.ts`, `packages/http-app/src/app.ts` |
| V13.4.3 | 2 | No directory listings | Met | Assets are served from a fixed map: `packages/admin-ui/src` |
| V13.4.4 | 2 | TRACE is not supported | Met | The platform `Request` rejects TRACE (400): `apps/cli/src/serve/node-http.ts` |
| V13.4.5 | 2 | Documentation and monitoring endpoints only on purpose | Met | `/healthz` returns `ok`; the public catalogue is opt-in: `packages/http-app/src/app.ts` |

## V14 Data Protection

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V14.1.1 | 2 | Sensitive data is identified and classified | Met | `docs/security/data-protection.md` |
| V14.1.2 | 2 | Protection requirements per level | Met | Four levels with requirements, each field assigned: `docs/security/data-protection.md` (section 10) |
| V14.2.1 | 1 | No secrets in URLs or query strings | Met | Tokens in headers; the bootstrap code is in the fragment: `packages/http-app/src/mcp.ts`, `packages/http-app/src/admin/bootstrap-link.ts` |
| V14.2.2 | 2 | Sensitive data is not cached on the server | Met | `no-store`; the optional cache excludes personal data: `packages/http-app/src/security.ts`, `docs/security/data-protection.md` |
| V14.2.3 | 2 | No sensitive data to third parties | Met | No trackers; telemetry is opt-in and holds no values: `packages/core/src/telemetry` |
| V14.2.4 | 2 | Controls per protection level are implemented | Partly | Controls listed per requirement in `docs/security/data-protection.md` (section 10); three are not met (F1, F3, F4): pending writes not sealed until they end or expire, plain http refused only when a trusted proxy reports it, the mode of an existing database file only warned about |
| V14.3.1 | 1 | Client storage is cleared after the session | Met | No browser storage is used and pages are `no-store`: `packages/admin-ui/src`, `packages/http-app/src/security.ts` |
| V14.3.2 | 2 | `Cache-Control: no-store` | Met | `packages/http-app/src/security.ts` |
| V14.3.3 | 2 | No sensitive data in browser storage | Met | Only session cookies: `packages/http-app/src/panel/http.ts` |

## V15 Secure Coding and Architecture

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V15.1.1 | 1 | Risk-based time frames to fix vulnerable components | Met | Time limits by severity: `SECURITY.md` |
| V15.1.2 | 2 | Inventory of components from trusted sources | Met | Lockfile, pinned registry rules, SBOM on releases: `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `docs/dev/releasing.md` |
| V15.1.3 | 2 | Resource-demanding functions are documented | Met | Each tool states its upstream cost: `docs/reference/tools.md` |
| V15.2.1 | 1 | No component is past its update or fix time frame | Met | The weekly run fails on an advisory past its limit, on `main` and on the latest release, and on a fixable critical or high finding in the published image of the latest release: `scripts/check-advisories.ts`, `.github/workflows/security.yml`, `.github/workflows/docker.yml`. Medium and low findings of the image rely on the weekly digest update: `renovate.json` |
| V15.2.2 | 2 | Defences for resource-demanding functions | Met | Cost ceilings, concurrency, timeouts, caps: `packages/core/src/http/upstream-gate.ts`, `packages/http-app/src/app.ts` |
| V15.2.3 | 2 | Production holds no test or sample code | Met | Published package and image ship `dist` only: `apps/cli/package.json`, `docker/Dockerfile` |
| V15.3.1 | 1 | Only the needed fields are returned | Met | `packages/http-app/src/admin/views.ts`, `packages/core/src/output` |
| V15.3.2 | 2 | Outbound calls do not follow redirects | Met | `packages/core/src/outbound.ts`, `packages/auth/src/identity/http.ts` |
| V15.3.3 | 2 | Mass assignment is prevented | Met | Strict schemas per operation: `packages/http-app/src/admin/schemas.ts` |
| V15.3.4 | 2 | The client's IP address is carried in fields the user cannot forge | Met | `apps/cli/src/serve/client-address.ts`, `apps/worker/src/edge.ts` |
| V15.3.5 | 2 | Types are checked and comparisons strict | Met | TypeScript strict, schemas, Biome: `tsconfig.base.json`, `packages/http-app/src/admin/schemas.ts` |
| V15.3.6 | 2 | No prototype pollution | Met | No deep merge of input; unknown keys are refused: `packages/http-app/src/admin/schemas.ts`, `packages/auth/src/config-file.ts` |
| V15.3.7 | 2 | HTTP parameter pollution is handled | Met | Repeated parameters are refused: `packages/http-app/src/admin/api.ts`, `packages/http-app/src/oauth/authorize.ts` |

## V16 Security Logging and Error Handling

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V16.1.1 | 2 | Inventory of logging | Met | `docs/security/logging.md` |
| V16.2.1 | 2 | Entries say when, where, who, what | Met | Time, request id, person, token and action; the audit log holds no client address, on purpose. Admin log lines carry the ids since P9-06: `docs/security/logging.md`, `packages/http-app/src/audit.ts`, `packages/http-app/src/admin/api.ts` |
| V16.2.2 | 2 | UTC or explicit offset | Met | ISO 8601 UTC and epoch milliseconds: `packages/core/src/logger.ts`, `packages/http-app/src/audit.ts` |
| V16.2.3 | 2 | Logs go only to documented sinks | Met | `docs/security/logging.md` |
| V16.2.4 | 2 | Common log format | Met | JSON lines: `packages/core/src/logger.ts` |
| V16.2.5 | 2 | Sensitive data is logged by its protection level | Met | Redaction, `Secret`, argument names only: `packages/core/src/redact.ts`, `docs/security/logging.md` |
| V16.3.1 | 2 | Authentication successes and failures are logged | Met | Sign-ins, token refreshes (a row per device and hour), refusals, admin requests, tool calls, and an `authenticated` line for MCP use that calls no tool: `packages/http-app/src/mcp.ts`, `packages/http-app/src/oauth/token.ts`, `docs/security/logging.md` |
| V16.3.2 | 2 | Failed authorization is logged | Met | MCP and admin changes leave rows; a refused panel role, admin read or admin token of a known person leaves a line and a throttled row: `packages/http-app/src/security-log.ts`, `docs/security/logging.md` |
| V16.3.3 | 2 | Attempts to bypass controls are logged | Met | Limits, grants, CSRF tokens, `Host`, `Origin` and reported plain http leave a log line (a known person also a row): `packages/http-app/src/security-log.ts`, `packages/http-app/src/app.ts`, `apps/worker/src/index.ts` |
| V16.3.4 | 2 | Unexpected errors and control failures are logged | Met | `packages/core/src/logger.ts`, `packages/http-app/src/mcp.ts` |
| V16.4.1 | 2 | Log injection is prevented | Met | `JSON.stringify` per line: `packages/core/src/logger.ts` |
| V16.4.2 | 2 | Logs are protected from reading and modification | Partly | Role-gated reads; `MB_AUDIT_LOG` puts a copy off the database (off by default). The table is not tamper-evident: accepted risk, ADR-0040 |
| V16.4.3 | 2 | Logs are sent to a separate system | Partly | `MB_AUDIT_LOG` (off by default) writes every audit row to standard error for the operator's log system; sending it there is the operator's: ADR-0040, `docs/security/logging.md` |
| V16.5.1 | 2 | Generic messages on unexpected errors | Met | `packages/http-app/src/app.ts`, `packages/http-app/src/http.ts` |
| V16.5.2 | 2 | Secure behaviour when an external resource fails | Met | Timeouts, pauses and capped retries: `packages/core/src/http/upstream-gate.ts`, `packages/core/src/outbound.ts` |
| V16.5.3 | 2 | Fails closed | Met | A failing limit store or access lookup refuses: `packages/http-app/src/mcp.ts`, `packages/http-app/src/panel/middleware.ts` |

## V17 WebRTC

| Id | L | Requirement (paraphrase) | Status | Evidence or reason |
|---|---|---|---|---|
| V17.1.1 | 2 | TURN address restrictions | N/A | No WebRTC. |
| V17.2.1 | 2 | DTLS key management | N/A | No WebRTC. |
| V17.2.2 | 2 | DTLS cipher suites | N/A | No WebRTC. |
| V17.2.3 | 2 | SRTP authentication | N/A | No WebRTC. |
| V17.2.4 | 2 | Media server robustness | N/A | No WebRTC. |
| V17.3.1 | 2 | Signalling flood handling | N/A | No WebRTC. |
| V17.3.2 | 2 | Malformed signalling handling | N/A | No WebRTC. |

## Accepted risks

| Id | Rows | Risk | Reason |
|---|---|---|---|
| A1 | V3.4.2 | OAuth token answers carry `Access-Control-Allow-Origin: *`. | Browser-based public clients need it (ADR-0023). No cookie or other ambient credential is accepted there; a page needs the code and verifier, or the refresh token, to get anything. |
| A2 | V7.5.2 | Ending one's other sessions does not ask to sign in again. | It only removes access. A person who suspects a stolen session should be able to act at once. |
| A3 | V11.2.2 | Algorithms are fixed in code, not configurable. | Sealed records carry a format version, so a release can introduce another algorithm. Key rotation only re-wraps the data key and leaves the content as it is (`rewrap` in `packages/auth/src/seal.ts`): changing the content cipher needs a migration that opens and seals each secret again. A configurable choice adds a downgrade surface. |
| A4 | V13.3.1 | No key vault: the master key and client secrets come from the environment or Worker secrets. | A self-hosted server must run without a cloud service. The guide says how to inject them from a secret manager where one exists (section 6). |
| A5 | V10.4.5 | A rotated refresh token used again within 30 seconds gets the same new pair, without revocation or an audit row. | Real clients send one refresh twice at once, and revoking would disconnect them (ADR-0023, T42). Limits: the same client id (a confidential client also needs its secret), 30 seconds, the same pair and never a new one, a later use revokes the whole device, the sealed pair is cleared after the window, and the device ends after 90 days. |
| A6 | V10.4.1 | A loopback redirect URI matches on any port. | RFC 8252 section 7.3 requires it for native apps. Host and path must still match, the code needs the PKCE verifier and goes only to the person's own machine. |
| A7 | V10.7.3 | A consent cannot be edited. | Revoking and approving again changes it, and a new approval shows the current choices. Access also follows the person's grant, which an admin can narrow. |
| A8 | V1.3.6, V13.2.4, V13.2.5 | With OAuth on and `MB_OAUTH_CLIENT_HOSTS` unset, the client-metadata fetch can reach any public https host. | It is how client ID metadata documents work (ADR-0023). OAuth is off by default, the fetch is only for a signed-in person, https only, size and time limited, no redirects, and private addresses are refused. Set `MB_OAUTH_CLIENT_HOSTS` to restrict it. |
| A9 | V7.2.2 | Admin and device tokens are long-lived bearer secrets. | The admin CLI and MCP clients without OAuth need them. They are 256-bit, stored hashed, expire and can be revoked; OAuth is the alternative for MCP clients. |
| A10 | V13.2.1 | Mirakl API keys and the collector's headers are static credentials. | They are what those services issue. Mirakl OAuth client credentials give short-lived tokens where the instance offers them; the collector is optional, https only and receives no values. |

## Tasks for the open rows

| Task | Theme | Rows |
|---|---|---|
| [P9-10](../tasks/phase-9/P9-10-transport-security.md) | Transport security at the edge | V4.1.2, V12.1.1, V12.1.2, V12.2.1, V12.3.1, V12.3.3 |
| [P9-11](../tasks/phase-9/P9-11-sign-in-assurance.md) | Sign-in assurance and federated sessions | V6.1.3, V6.3.3, V6.3.4, V6.8.1, V6.8.4, V7.1.1, V7.1.3, V7.5.1, V7.6.1, V7.6.2 |
| [P9-12](../tasks/phase-9/P9-12-session-termination.md) | Session termination | V7.4.4, V7.4.5 |
| [P9-13](../tasks/phase-9/P9-13-security-logging.md) | Security event logging | V16.3.1, V16.3.2, V16.3.3, V16.4.2, V16.4.3 |
| [P9-14](../tasks/phase-9/P9-14-written-security-rules.md) | Written security rules | V2.1.2, V11.1.1, V14.1.2, V14.2.4, V15.1.1, V15.2.1 |

## Keeping it current

A change that adds an authentication path, an endpoint, a cryptographic use, a log sink or an outbound destination
updates the rows it touches in the same pull request.
