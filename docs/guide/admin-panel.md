# The admin panel

The team server ([`mirakl-bridge serve`](self-hosting.md) or the [Cloudflare Worker](cloudflare.md)) has a web panel.
Owners and admins manage the server in it; every person who can sign in connects their assistant from it and, where a
workspace allows it, stores their own Mirakl key. Everything the panel does is also possible with the admin API and the
`admin` commands, which stay the way to automate and to recover. Decisions behind it:
[ADR-0022](../adr/0022-identity-and-admin-panel.md); what it protects and how: the
[threat model](../THREAT_MODEL.md) (T35 to T37). Connecting claude.ai, the mobile apps and IDEs with OAuth, and the
Connected apps screen, are in [Connecting with OAuth](oauth.md).

The panel is server-rendered HTML with a strict Content-Security-Policy, no third-party script, style or font, and it
works without JavaScript. Sign-in is optional: with no provider configured the panel says "no sign-in configured" and
everything else works as before (device tokens, admin tokens, the CLI).

## 1. What you need

- A running team server with `MB_PUBLIC_URL` set to the address people use, over `https` (a session cookie marked
  `Secure` is not sent over plain `http`; only an `http` loopback address gets the plain cookie, for testing).
- `MB_PUBLIC_URL` is also the base of every redirect address below. If it changes, register the new addresses with the
  providers.
- At least one provider from section 2.
- The same master key as always: the sign-in state in transit is sealed under a key derived from it, so a restart with
  another master key only cancels sign-ins in progress.

The settings are environment variables of `serve`. On Workers, client secrets are Worker secrets and everything else a
`vars` entry (see [Cloudflare](cloudflare.md#sign-in-to-the-panel)). A provider whose variables are half there (a client
id without its secret) stops the server at start with the name of the missing variable, never a value. Providers are
configured by the host operator only: nothing about them is stored in the database or editable in the panel, so a person
who gets into the panel cannot point sign-in at a provider they control.

## 2. Enabling a provider

Each provider has one redirect address, `<MB_PUBLIC_URL>/auth/callback/<provider>` (Cloudflare Access has none). Copy it
exactly: providers compare it character by character. The examples use `https://mirakl-bridge.example.com`.

You can enable several providers; the sign-in page shows one button each, in the order Google, GitHub, generic OpenID
Connect, Cloudflare Access.

An email address counts only when the provider says it is verified. Every provider you enable is trusted equally to
verify email ownership (see [section 11](#11-what-to-know-before-you-rely-on-it)), so enable only providers whose
accounts you trust.

### Google

1. In the Google Cloud console, open the project you want to use, then APIs and services, OAuth consent screen. Choose
   "Internal" if everyone has a Google Workspace account in your organisation, otherwise "External".
2. Credentials, Create credentials, OAuth client ID, application type "Web application".
3. Under "Authorized redirect URIs" add `https://mirakl-bridge.example.com/auth/callback/google`.
4. Set the server's environment:

```sh
export MB_GOOGLE_CLIENT_ID=<client id>
export MB_GOOGLE_CLIENT_SECRET=<client secret>
export MB_GOOGLE_HOSTED_DOMAIN=example.com    # optional: only accounts of this Google Workspace domain
```

`MB_GOOGLE_HOSTED_DOMAIN` is checked against the `hd` claim of the verified ID token, not against the request parameter
(which a person can remove), so it is a real restriction. Accounts outside the domain are refused.

**Strict re-authentication.** Sensitive actions ask for a sign-in under ten minutes old (section 6). Google documents no
`prompt=login`; the server asks for `auth_time` through the `claims` parameter on every sign-in, treats an old value as an
old sign-in, and accepts a re-authentication only with a value at most five minutes old. So with `auth_time` on, a person
whose Google session is old may have to sign out of Google before a sensitive action.
Google sends `auth_time` only when the project is set up to send it: if the ID token has none, the round trip through
Google counts as the re-authentication, which is weaker (a person who is still signed in to Google is sent back without
typing anything). For the strict form, enable `auth_time` in the Google settings of your Cloud project and check with a
test sign-in: after it, a sensitive action must ask for the password again.

### GitHub

1. GitHub, Settings, Developer settings, OAuth Apps, New OAuth App (or the same under an organisation).
2. "Authorization callback URL": `https://mirakl-bridge.example.com/auth/callback/github`.
3. Generate a client secret, then:

```sh
export MB_GITHUB_CLIENT_ID=<client id>
export MB_GITHUB_CLIENT_SECRET=<client secret>
```

The server requests the scopes `read:user user:email` and uses only the primary email address, and only if GitHub marks it
verified. GitHub has no way to force a new password prompt, so a re-authentication through GitHub is the round trip and
may sign the person in silently if their GitHub session is alive. GitHub does not tell the server which organisation a
person belongs to; use invitations (section 3), not `MB_LOGIN_ALLOW_DOMAINS`, to decide who may sign in.

### Generic OpenID Connect

Any provider with an OpenID Connect discovery document (Okta, Microsoft Entra ID, Keycloak, Authentik, and so on).

1. Create a "web" or "confidential" client at the provider with the authorization-code flow.
2. Redirect URI: `https://mirakl-bridge.example.com/auth/callback/oidc`.
3. Configure the server:

```sh
export MB_OIDC_ISSUER=https://id.example.com/realms/team     # the issuer URL, exactly as the provider's discovery document names it
export MB_OIDC_CLIENT_ID=<client id>
export MB_OIDC_CLIENT_SECRET=<client secret>
export MB_OIDC_LABEL="Company sign-in"                       # optional: the button's text (default "Single sign-on")
export MB_OIDC_SCOPES="openid email profile"                 # optional; must include openid
```

The issuer must be an `https` address (an `http` loopback issuer is accepted only with `MB_TEST_MODE=true`, for tests).
The server fetches `<issuer>/.well-known/openid-configuration`, accepts only an `iss` equal to the configured issuer,
and calls only the issuer's host and the `https` endpoints its discovery document names. The provider must sign ID tokens
with an asymmetric algorithm and send `email` and `email_verified: true` (the string `"true"` is accepted too, because
some providers send it). Stored identities include the issuer, so changing `MB_OIDC_ISSUER` later does not let a colliding
`sub` at the new provider sign in as someone bound under the old one: people bind again.

For re-authentication the server sends `max_age=0` and `prompt=login` and requires an `auth_time` claim at most five
minutes old. A sign-in without `auth_time` is never recent, whether or not it was a re-authentication: people can sign in
and read, but a sensitive action shows a page saying that the provider did not say when they signed in. Ask the provider
to include `auth_time`, or make the change with `mirakl-bridge admin` or the admin API. The first owner setup still
works.

### Cloudflare Access

Use this when the panel is already behind [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/)
and you want people to sign in with whatever Access accepts. It has no redirect flow: Access authenticates the request and
adds a signed `Cf-Access-Jwt-Assertion` header, which the server verifies against your team's keys.

1. In Cloudflare Zero Trust, Access, Applications, add a "Self-hosted" application for your server's host name.
2. Protect only the sign-in start path: destination path `/auth/start/cf-access` (or `/auth/*` if Access is the only
   provider). **Do not put `/w/` (the MCP endpoints), `/admin/api/` or `/healthz` behind Access**: assistants send device
   tokens, not Access sessions, and would be refused.
3. Add a policy for the people who may sign in (for example emails ending in your domain). Set the session duration
   deliberately: it is the real control over how long someone stays signed in (see section 4).
4. Copy the application's "Application Audience (AUD) tag" and your team name (`<team>.cloudflareaccess.com`).

```sh
export MB_CF_ACCESS_TEAM=myteam                     # or myteam.cloudflareaccess.com
export MB_CF_ACCESS_AUD=<application audience tag>
```

Access reuses its session without asking the person anything, and the assertion's `iat` says only when that copy of the
token was issued. So the server asks your team's `/cdn-cgi/access/get-identity` endpoint when the person logged in. A
re-authentication needs a login at most five minutes old. When it is older, the panel shows a link that signs the person
out of Access (every application behind it) so that the next sign-in is a new one. Access may take that new login from a
live session at your identity provider without a password prompt. The call is the one Cloudflare documents for the
[application token](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/application-token/).
If it gives no usable login time, sign-in works but sensitive actions are refused with a page that says so (see
Troubleshooting). An Access application with a binding cookie is untested: that cookie never reaches this server, so
the call may be refused.

The team and the audience come from configuration only; the server ignores a `CF_Authorization` cookie that a browser
sends and refuses a service-token assertion (no email). A request to `/auth/start/cf-access` that does not come through Access has no header and
is refused like any failed sign-in.

## 3. Who may sign in

An identity (provider and the provider's id for the person) is one of:

1. already bound to a person: signs in (refused if the person is disabled);
2. not bound, with a verified email equal to the email of a person an admin created who has no identity yet: binds to
   that person once, and signs in. This is the invitation: add the person in the panel (Users, "Add a person") or with
   `admin user add`, and tell them to sign in with the provider that knows that email;
3. not bound, with a verified email whose domain is in `MB_LOGIN_ALLOW_DOMAINS` and no person with that email: a new
   **member** is created and bound;
4. anything else: refused. The page, the audit row and the timing are the same for every reason, so a refusal does not
   tell a stranger whether an email has an account.

```sh
export MB_LOGIN_ALLOW_DOMAINS=example.com,example.org   # optional; comma-separated domains, exact match, no wildcards
```

Automatic creation never makes an admin or an owner. It needs a provider configured (the server refuses the setting
without one). Someone with a mailbox at an allowed domain who signs in becomes a member with no grants: they see the
connect page with nothing in it until an admin grants them a workspace.

A person has at most one bound identity. To make someone sign in from scratch (they changed provider, or an account was
taken over), unbind them: Users, the person, "Unbind identity" in the panel, or
`mirakl-bridge admin user unbind --user EMAIL`. It removes the identity and ends their sessions; their next sign-in binds
again by verified email. For admins and owners this needs an owner.

## 4. Sign-in pathways and sessions

### Pathways and their strength

The server holds no passwords and checks no second factor. **It assumes a sign-in proves a single factor unless the
provider says otherwise. Enforce multi-factor authentication at the provider** (for Access, with an Access policy or
Access's own multi-factor setting).

| Pathway | Who it is | What it proves | Re-authentication for a sensitive action | Lifetime |
|---|---|---|---|---|
| Generic OpenID Connect | a person | the issuer's sign-in; `amr`, `acr` if it sends them | strong: a new prompt, with `auth_time` at most five minutes old; without `auth_time` no sign-in is recent | session limits below |
| Google | a person | a Google sign-in; `amr` only if the project enables it | strong only if the project sends `auth_time` (asked at every sign-in); otherwise weaker: may be silent | session limits below |
| Cloudflare Access | a person | your Access policy | an Access login at most five minutes old; may be silent at the identity provider | session limits below, and Access's own |
| GitHub | a person | a GitHub sign-in | weaker: GitHub cannot be made to prompt, so it may be silent | session limits below |
| Setup code | the first owner | a sign-in above plus a one-time code | not applicable | code: one hour, once |
| OAuth for MCP clients ([guide](oauth.md)) | an app a signed-in person approved | the person's session at approval | none after approval | access token 1 hour; the connection at most 90 days |
| Device token | an assistant | possession of the token | none | 90 days by default, until revoked |
| Admin token | the admin API and remote CLI | possession of the token | none | 30 days by default, at most 365, until revoked |
| Local CLI | whoever controls the host | access to the database and the master key | none | per command |

An invited person is bound to the first identity, from any enabled provider, whose verified email matches. Every enabled
provider is trusted for every email (accepted risk, [ADR-0039](../adr/0039-sign-in-assurance-and-ending-every-session.md)):
enable only providers that verify email ownership.

### Stricter settings

| Setting | Effect | Default |
|---|---|---|
| `MB_REAUTH_REQUIRE_PROOF` | `true`: sensitive actions need a sign-in time the provider states. GitHub can never do them in the panel; Google only when it sends `auth_time` (generic OpenID Connect needs it with the setting off too). Use the command line or the admin API instead, or another provider (unbind the person first). The server warns at start when no enabled provider can prove it. | `false` |
| `MB_LOGIN_REQUIRE_AMR` | comma-separated `amr` values; a sign-in must carry one of them, for example `mfa,hwk,otp` | unset |
| `MB_LOGIN_REQUIRE_ACR` | comma-separated `acr` values; a sign-in's `acr` must be one of them (also sent to generic OpenID Connect as `acr_values`) | unset |

With `MB_LOGIN_REQUIRE_AMR` or `MB_LOGIN_REQUIRE_ACR`, a sign-in without the claim is refused (log reason `assurance`):

| Provider | `amr` | `acr` |
|---|---|---|
| Generic OpenID Connect | if the issuer sends it (optional in the standard) | if the issuer sends it |
| Google | only if enabled in the Google project (the server asks for it) | not documented |
| GitHub | never: every GitHub sign-in is refused | never |
| Cloudflare Access | from the assertion, else from the `get-identity` answer for the same email; present only when your identity provider shares it, so check yours first | not documented |

Read what your provider really sends before turning these on: a wrong value locks everyone out of the panel. The command
line on the host still works. Existing sessions are not checked again: end every session after a change.

A sign-in starts only from this server's own pages, the address bar or a bookmark (`Sec-Fetch-Site`). A link on another
site shows the sign-in page instead, so nobody is signed in without a click.

### Sessions

| Setting | Meaning | Default | Range |
|---|---|---|---|
| `MB_SESSION_IDLE_MINUTES` | a session ends after this long without a request | 30 | 5 to 1440 |
| `MB_SESSION_MAX_HOURS` | a session ends this long after sign-in, whatever the activity | 12 | 1 to 168 |

The idle time cannot be longer than the maximum. Sessions are stored on the server (only a hash of the cookie's secret is
kept) in a cookie named `__Host-mb_session` (`Secure`, `HttpOnly`, `SameSite=Lax`). Every sign-in makes a new session, a
person keeps at most 20 (the oldest ends), signing out deletes it, and disabling, demoting, unbinding or erasing a person
ends all of theirs at once. People see and end their own under Account, My sessions; owners and admins end a person's
sessions from Users. Expired sessions are deleted with the daily or six-hourly audit purge.

Why these limits: the defaults (30 minutes, 12 hours) end an unattended browser quickly and fit one working day. The
upper bounds (a day idle, seven days in all) are there for a small team on managed, locked devices that reads more than it
changes; sensitive actions still ask for a sign-in under ten minutes old. Longer values give a stolen cookie more time:
do not raise them on shared or unmanaged devices.

**Provider sessions.** The panel's session is its own. It does not follow the provider's: signing out of the provider,
or disabling the account there, does not end a live panel session, and signing out of the panel does not sign out of the
provider (no single logout). So on a shared computer sign out of both, and when someone leaves, disable them in the panel
too. A re-authentication replaces the panel session with a new one.

**Ending every session.** After an incident an owner ends every session at once: Users, "End every session" (needs a
recent sign-in and a confirmation), `mirakl-bridge admin session end-all`, or `POST /admin/api/v1/sessions/end-all`.
The owner's own session ends too. Device tokens, admin tokens and connected apps are not sessions and keep working:
revoke them under Tokens and Connected apps (`admin token revoke`, `admin oauth disable`). Provider sessions are not
ended either: a person whose provider session is live can sign in again with one click.

Panel requests are limited to 120 a minute per session and 300 a minute per person across sessions; a person signing in
more than ten times in ten minutes is refused.

## 5. The first owner

A new server has no owner and nobody can use the panel until there is one. The owner is made with a one-time code (256
bits, valid one hour, stored only as a hash, used once):

- **`serve`:** on the host, with `MB_DATABASE` and `MB_MASTER_KEY` set, run

  ```sh
  mirakl-bridge admin setup-code            # prints the code once; a new run replaces an unused code
  ```

  It refuses when an owner exists. `--ttl-minutes N` changes the validity.
- **Workers:** the link `pnpm cf:setup` prints ends in `#<code>`; the code is the part after the `#`. See
  [Cloudflare](cloudflare.md#2-the-first-owner).

Then open `https://mirakl-bridge.example.com/`, choose a provider and sign in. A sign-in that matches no person on a
server with no owner lands on **Set up this server**: paste the code there (`/auth/setup`). The code is sent in the
form body, never in a URL or a log. It makes you the owner, with the name and verified email your provider gave, and
binds your identity. Any failure (wrong, used or expired code) gives the same answer. Until it is redeemed or expires,
whoever holds the code and can sign in with an enabled provider can become the owner: use it at once.

The older ways still work: `mirakl-bridge admin init` (owner and admin token, for the CLI and remote administration) and
the `/admin/bootstrap` link on Workers. A server always keeps at least one enabled owner: demoting, disabling or erasing
the last one is refused.

![Sign-in page of the panel](img/panel/sign-in.png)

## 6. Roles

| | Member | Admin | Owner |
|---|---|---|---|
| Connect page, own device tokens, own keys, own sessions | yes | yes | yes |
| Instances, credentials: view | no | yes | yes |
| Instances, credentials: add, replace a secret, delete | no | no | yes |
| Workspaces and grants: create, change, delete | no | yes | yes |
| Turn the customer-data or accounting switch on (workspace or grant) | no | no | yes |
| Users: add, disable and enable, erase, end sessions, unbind | no | members only | everyone |
| End every session on the server | no | no | yes |
| Create, promote, demote, disable, erase or unbind an admin or an owner | no | no | yes |
| Device token for yourself | yes | yes | yes |
| Device token for someone else | no | no | yes (never on a `personal` workspace) |
| Revoke an admin token (of someone else) | no | no | yes |
| Audit viewer, CSV export, usage | no | yes | yes |
| Connected apps: view, disable and enable an app | no | yes | yes |
| Self-registration (DCR) switch | no | no | yes |
| Revoke the OAuth connections of your own account | yes | yes | yes |

The rules are those of the admin API: the panel and the API call the same operations, so one role check and one audit row
apply to both. A change of role takes effect on the next request. The panel refuses a change of your own role.

**Re-authentication.** These actions need a sign-in under ten minutes old; otherwise the panel sends the person through the
provider again and returns them to the form: adding, replacing or deleting an instance or a credential, deleting a
workspace, turning a data switch on, changing a role, disabling, enabling, erasing or unbinding a person, creating an admin
or an owner, revoking an admin token, making a device token for someone else, and storing or deleting a personal key, disabling or enabling a connected app and switching self-registration, and ending every session. Ending
one person's sessions, creating a member, making your own device token and reading pages do not need it. How strong a re-authentication
is depends on the provider (section 4).

## 7. Workspaces, grants, data switches and the shop picker

**Workspaces** (Workspaces, New) have an instance, a role (operator or seller), the tool groups they offer, the two data
switches, and one of three modes:

| Mode | Whose Mirakl key | Use it when |
|---|---|---|
| `stored` | one shared credential, stored encrypted | the team shares one key (the usual case) |
| `pass-through` | the caller's own, sent with each request (`X-Mirakl-Authorization`); needs `MB_PASS_THROUGH=true` | nothing may be stored on the server |
| `personal` | each person stores their own key under Account, My keys | each person has their own shop key and should only use that |

A `personal` workspace has no shared credential. Each person with a grant stores a key; the server checks it against the
workspace's instance when it is saved (it must authenticate with the workspace's role), keeps it encrypted, never shows it
again, and uses it only for that person's calls. A person without a key gets `MB_WORKSPACE_UNAVAILABLE` with a hint to
store one. Deleting a grant, a workspace or the person deletes their key. A person can hold at most 20 keys, and 10 checks
of a key per 10 minutes are allowed. Admins see only metadata of a personal key (the hint, the check result) and can
delete it; nobody can read it, and nobody but the key's owner can make a device token that uses it.

![The Workspaces page](img/panel/workspaces.png)

**Grants** give one person one workspace: a subset of its tool groups, the two data switches (off by default) and, on
operator workspaces, a list of shops. What a person can do is the workspace **and** the grant. Admins can widen a grant's
groups and shop list; **turning customer data or accounting on is owner-only**, for a workspace and for a grant, and asks
the owner to sign in again.

**Quotas.** The workspace page has a quota form (what each person may use of it per UTC day and month, in tool calls and
Mirakl requests) and a link to the usage of the current day and month; the access page of a person overrides it. Owners
and admins may set them. See [quotas](self-hosting.md#quotas).

**The shop picker.** On an operator workspace the grant editor shows the instance's shops (one page of at most 100 from
`list_shops`, read with the workspace's own credential) as checkboxes. The stored value is the shop id; names are shown
escaped and cut to a fixed length. If the list is longer than one page, or you want shops the page does not show, type the
ids. Leave the list empty for every shop. A seller workspace has no list: its key already sees one shop.

![The grant editor with the shop picker](img/panel/grant-editor.png)

## 8. Connecting assistants, devices and keys

Everyone who is signed in has an **Account** area:

- **Connect** lists the workspaces the person has a grant for. A workspace's page shows the MCP address and ready settings
  for Claude Code, Claude Desktop (through `mcp-remote`), VS Code, Cursor, Windsurf and a generic form, and a button that
  makes a **device token**. The token is shown once, on the page that answers the button, and nowhere else (there is no
  redirect, which would put it in a URL). The settings carry a placeholder, not the token.
- **My devices** lists the person's device tokens (label, workspace, expiry, last use) and revokes them. Connections
  made with OAuth are listed here too, marked "Connected app" with the app's name and the address it was verified at.
- **My keys** stores the person's own Mirakl keys for `personal` workspaces (re-authentication needed).
- **My sessions** lists and ends the person's browser sessions.

A person can hold 10 live devices (device tokens and OAuth connections together) and make 20 device tokens an hour; a
device lasts 90 days by default. When OAuth is served, the connect page also says that clients which support it can
connect with just the address.

**Connected apps** (`/admin/oauth`, owners and admins) lists the apps people have connected with OAuth, disables and
enables them, shows the refusals of the last 24 hours and holds the owner's switch for apps that register themselves.
Changes ask for a recent sign-in. See [Connecting with OAuth](oauth.md#5-administering-connected-apps).

![The Connect page](img/panel/connect.png)

![My keys page](img/panel/my-keys.png)

Owners and admins also see **Tokens**: every token with its person, workspace, kind, expiry and last use, filters, and
revocation. Making a token for someone else is owner-only (section 6); making admin tokens stays a CLI action
(`admin token create --kind admin`).

## 9. Audit, export and usage

**Audit** (`/admin/audit`, admins and owners) shows the audit log with filters for kind, action, outcome, person, workspace,
error code and period. Names are looked up for the page; the log itself holds ids, action names and codes, never an
argument value or anything Mirakl returned, so nothing upstream is ever shown there. Lists use keyset paging, so a page costs
the same however large the log is.

**CSV export** is a button on that page. It is a POST (so another site cannot trigger it), records an `audit.export` row
first, reads at most 50,000 rows and stops with a `#` comment line if the period had more. Cells that start with `=`, `+`,
`-` or `@` are neutralised so spreadsheets do not run them.

**Usage** (`/admin/usage`) counts tool calls and upstream requests per workspace, tool and person for the last 24 hours, 7
or 30 days.

Rows are kept for `MB_AUDIT_RETENTION_DAYS` (default 90). See [logging](../security/logging.md) for the actions recorded
(sign-ins, sign-outs, refusals, setup, binds, personal keys, exports).

![The Audit page](img/panel/audit.png)

## 10. Reverse proxies and which paths to expose

The panel uses the same listener as the MCP endpoints. Expose:

| Path | What | Who needs it |
|---|---|---|
| `/w/<workspace>/mcp` | the MCP endpoints | assistants |
| `/healthz` | health | your monitoring |
| `/auth/` | sign-in, callbacks, setup, sign-out | everyone who signs in |
| `/account/` | connect page, own devices, keys, sessions | everyone who signs in |
| `/assets/` | the panel's stylesheet and script (content-hashed, immutable) | everyone who signs in |
| `/` | redirects to `/account` or the sign-in page | everyone who signs in |
| `/admin/` | the admin screens, **and** the admin API (`/admin/api/v1/`) and the bootstrap link | owners and admins only |
| `/.well-known/oauth-protected-resource/` and `/.well-known/oauth-authorization-server` | OAuth metadata | assistants and their servers |
| `/oauth/` | OAuth: consent page, token, revocation, registration | people (the consent page), assistants and their servers (the rest) |

If you want the administration reachable only from your office network or a VPN, leave `/admin/` unexposed on the public
proxy: members still sign in and connect through `/auth/`, `/account/` and `/assets/`, and admins use a second route or
address for `/admin/`. The host check applies to every path: a request must carry the host of `MB_PUBLIC_URL`, so
both routes use the same host name. Forward `Host` and set `MB_TRUSTED_PROXIES` as described in
[the proxy section](self-hosting.md#11-tls-and-reverse-proxy).

## 11. What to know before you rely on it

- **Email binding trusts every enabled provider equally.** A person an admin created is bound to the first identity whose
  verified email matches. If one enabled provider lets people claim an email they do not own, that provider can take over
  an invited person's account. Enable only providers that verify email ownership; for a generic OpenID Connect provider,
  the issuer must set `email_verified` honestly.
- **Re-authentication is as strong as the provider** (section 4). `MB_REAUTH_REQUIRE_PROOF=true` refuses what cannot be
  proven. With Cloudflare Access, also set Access's own session duration and policy.
- **The setup code is open to any verified identity** while no owner exists. It is 256 bits, one hour and single use; the
  control is to run `admin setup-code` (or `cf:setup`) only when you are ready to use it.
- **Admins can widen grants** (tool groups, shops) within a workspace. Only the two data switches and the shared
  credentials are owner-only.
- **Providers are trusted for who a person is.** The panel does not store or check passwords. Disabling a person in the
  panel ends their sessions and stops their tokens, but does not touch their provider account.

Troubleshooting: a refused sign-in gives the same page for every reason, so read the server's log (`sign-in refused`, with
a reason code, never an email or a code) and the audit log (`auth`, `signin.refused`). Typical causes: the redirect
address registered with the provider differs from `<MB_PUBLIC_URL>/auth/callback/<provider>`; the email is not verified;
the person has no account and the domain is not in `MB_LOGIN_ALLOW_DOMAINS`; the person is disabled.

"Cloudflare Access did not report a login time": the log has `access login time unavailable` with a reason
(`status_4xx`, `status_5xx`, `status_2xx`, `redirect`, `timeout`, `unreachable`, `blocked`, `too_large`, `parse`,
`email_mismatch`, `iat_missing`, `iat_future`). `status_4xx` with a binding cookie on the Access application is the
untested combination above; `iat_future` points at the server's clock. Signing out of Access does not help while the
reason persists: use `mirakl-bridge admin` or the admin API.

"Your provider did not say when you signed in": the ID token has no `auth_time`. Turn it on at the provider.

## Settings reference

| Variable | Meaning | Default |
|---|---|---|
| `MB_GOOGLE_CLIENT_ID`, `MB_GOOGLE_CLIENT_SECRET` | Google sign-in | off |
| `MB_GOOGLE_HOSTED_DOMAIN` | only accounts of this Google Workspace domain | any |
| `MB_GITHUB_CLIENT_ID`, `MB_GITHUB_CLIENT_SECRET` | GitHub sign-in | off |
| `MB_OIDC_ISSUER`, `MB_OIDC_CLIENT_ID`, `MB_OIDC_CLIENT_SECRET` | generic OpenID Connect sign-in | off |
| `MB_OIDC_LABEL` | the generic provider's button text | `Single sign-on` |
| `MB_OIDC_SCOPES` | scopes, must include `openid` | `openid email profile` |
| `MB_CF_ACCESS_TEAM`, `MB_CF_ACCESS_AUD` | Cloudflare Access team and application audience tag | off |
| `MB_LOGIN_ALLOW_DOMAINS` | email domains whose verified sign-ins become members | none |
| `MB_OAUTH` | `true` turns OAuth for MCP clients on (it needs at least one provider above) | `false` |
| `MB_OAUTH_CLIENT_HOSTS` | hosts whose apps may identify themselves by address, comma-separated, `*.example.com` allowed | any public host |
| `MB_SESSION_IDLE_MINUTES` | idle session limit (5 to 1440) | `30` |
| `MB_SESSION_MAX_HOURS` | absolute session limit (1 to 168) | `12` |
| `MB_REAUTH_REQUIRE_PROOF` | sensitive actions need a sign-in time the provider states ([section 4](#stricter-settings)) | `false` |
| `MB_LOGIN_REQUIRE_AMR`, `MB_LOGIN_REQUIRE_ACR` | required `amr` / `acr` values ([section 4](#stricter-settings)) | unset |
