# Connecting with OAuth

A device token has to be copied from the panel into the client's settings. Many clients cannot take one: claude.ai on
the web, the Claude mobile apps and most IDEs expect the server to be an OAuth protected resource. With OAuth a person
adds the server's address, signs in, approves the app on a consent page, and the client gets its own tokens. Nothing is
pasted.

The team server ([`mirakl-bridge serve`](self-hosting.md) or the [Cloudflare Worker](cloudflare.md)) is both the
authorization server and the protected resource. Decisions and contracts: [ADR-0023](../adr/0023-oauth-for-mcp-clients.md).
What it protects and how: the [threat model](../THREAT_MODEL.md) (T38 to T47). Which real clients have been checked:
the [compatibility matrix](../reference/compatibility.md).

This is unrelated to Mirakl's own OAuth (the client credentials a connection uses to reach Mirakl). That stays a
credential kind.

## 1. What it gives

- A client connects with only the workspace address, `https://<server>/w/<slug>/mcp`.
- Each approval makes a **device** in the person's account, with the app's name on it. The person sees it under
  My devices and can revoke it. Admins see and can disable the app.
- Device tokens keep working beside OAuth. Use whichever the client supports.
- An OAuth token carries the scope `mirakl:read`, and `mirakl:write` only when the person ticks the box for it (see
  **Writes** below). It can do exactly what the person's grant on that workspace allows: no more and no less. Approving
  cannot widen it. To narrow access, change the grant.

## 2. What you need

- At least one sign-in provider ([admin panel guide](admin-panel.md#2-enabling-a-provider)). The consent page needs a
  signed-in person. With no provider, OAuth is not served and every OAuth path answers 404.
- `MB_PUBLIC_URL` over `https`, an origin without a path. It is the issuer, and every address in the metadata is built
  from it.
- For a web client (claude.ai) the address must be reachable from that service's servers, not only from your network:
  the client's servers fetch the metadata and call the token endpoint. A server on a private network works for clients
  that run on the person's own computer (an IDE, Claude Code), because their requests come from there.
- `MB_OAUTH=true` (OAuth is off by default, so an upgrade never turns it on by itself).
- The proxy in front must pass the OAuth paths ([section 8](#8-behind-a-reverse-proxy)).

## 3. How a member connects

1. In the client, add a custom connector or remote MCP server. Give it the workspace address from the connect page
   (`/account`), for example `https://mirakl-bridge.example.com/w/harbor/mcp`. Leave any client id and secret fields
   empty.
2. The client discovers the server and opens a browser page on your server. If the person is not signed in, they sign
   in first with one of the providers and are then returned to the same page.
3. The **consent page** shows who is asking and what they would get:
   - The app's name, next to what was checked about it. For an app that identifies itself by an address, the page shows
     that address ("from claude.ai"): the server read the app's description from it. For an app that registered itself
     (section 7) it says "registered on this server, not verified". The name is whatever the app calls itself, shown as
     plain text and cut to 60 characters, so treat it as a label, not as proof. The address is the part to check.
   - Where it will return: the web address it came from, "an app on this computer", or an app on this device.
   - The workspace's name and slug, the person's role there, the tool groups, whether customer data and accounting
     documents are included, and whether the shop list is narrowed.
   - Who is signed in, with a button to sign out. It leads to the sign-in page, and the next sign-in comes back to the
     same request.
4. **Approve** or **Deny**. Every authorization shows the page; nothing is remembered, so a second client, or the same
   client again, asks again. The form is valid for ten minutes.
5. On Approve, the client is sent back with a one-time code and exchanges it for tokens. The connection appears under
   **My devices** (`/account/devices`) as "Connected app: <name> (from <address>)".

Ask the assistant to run `whoami`: it names the workspace, the role and what the grant offers.

A workspace in `personal` mode needs the person's own Mirakl key first (Account, My keys). A pass-through workspace needs
the caller's key in an `X-Mirakl-Authorization` header on every request, which most OAuth clients cannot add: use a
device token there if your client can send the header.

**Writes.** An app that asks for the scope `mirakl:read mirakl:write` makes the consent page show an extra box, **unticked**:
"Also allow changes (experimental writes, each approved by you)". It appears only when the deployment, the workspace and
your grant all allow writes ([ADR-0024](../adr/0024-opt-in-writes.md)). Ticking it makes a token that may write; every
change is still shown to you and approved one at a time. The box is unticked each time, because consent is never
remembered, and a refresh keeps the scope of the first approval. A read-only token does not list write tools; one that
calls a write tool anyway, which a new consent would offer, gets HTTP 403 `insufficient_scope`, which tells the app to ask
again with the write scope (a new consent). Metadata lists both scopes. A token that may write stops writing while any
switch is off and writes again when the switch is turned back on; revoke the device to end it for good.

**Reconnecting.** Approving again for the same app and workspace replaces the person's earlier connection of that app:
the earlier device is revoked.

### From a phone

The Claude mobile apps use the connectors added in claude.ai on the web. Add the connector on the web first, approve it
there, and it appears in the mobile apps. The sign-in and the consent page open in the phone's browser when the app asks
for them. The requirement of section 2 applies: the server must be reachable from the internet.

## 4. Revoking

- **A person** opens `/account/devices` and revokes the device. The app's access token and refresh token stop working
  at once, because every token belongs to one device. The app can ask the person to approve it again.
- **An app can revoke itself.** Clients that disconnect properly call the revocation endpoint with a token; the device
  ends and the answer is 200 whether or not the token was known.
- **An admin** can revoke a person's device (as for any device token), disable the whole app (section 5), or disable
  the person. Deleting the grant or the workspace revokes the devices that depend on it.

Each person may hold at most 10 live devices, counting device tokens and OAuth connections together. At the cap, the
consent page is replaced by one that asks the person to revoke a device first. Nothing is shared in that case.

## 5. Administering: connected apps

Owners and admins open **Connected apps** (`/admin/oauth`). It lists every app that has been approved at least once:

| Column | Meaning |
|---|---|
| App | The name the app gave itself, with "from <address>" when its description was read from an address, and "not verified" otherwise. |
| Kind | "verified address" (a client metadata document) or "self-registered". |
| Returns to | The host or scheme of the addresses the app may return to. |
| Live devices | How many connections of this app are alive now. |
| Last used, Added, Status | When, and whether it is disabled. |

**Disabling an app** revokes all its devices at once and refuses new authorizations of it. Enabling it again lets
people connect again; the devices that were revoked stay revoked. Both ask for a recent sign-in. The same is in the
admin API and the CLI:

```sh
mirakl-bridge admin oauth clients            # list
mirakl-bridge admin oauth disable <id>       # revoke every device of the app, refuse new ones
mirakl-bridge admin oauth enable <id>
mirakl-bridge admin oauth dcr                # show the self-registration switch
mirakl-bridge admin oauth dcr on|off         # owner only
```

The screen also shows the refusals of the last 24 hours, counted by kind (for example a refused client, a
failed code or verifier, a replayed refresh token, a throttled caller). A sudden count of one kind is the first sign of
someone probing the endpoints. The audit log has the rows ([logging](../security/logging.md#3-the-audit-log)).

## 6. Which clients are accepted: `MB_OAUTH_CLIENT_HOSTS`

An app that has no earlier relationship with the server identifies itself with a **client id that is an `https`
address**. The server fetches the document at that address (name, return addresses) when a signed-in person starts an
authorization. Without a setting, any public host may be fetched. To accept only apps you expect, list the hosts:

```sh
export MB_OAUTH_CLIENT_HOSTS="claude.ai,*.example.com"
```

Host names, comma-separated. `*.example.com` allows `example.com` and its subdomains. A client from any other host is
refused before anything is fetched, and the person sees "the app could not be verified". The panel shows the list as it
is configured. Which hosts a given client uses is in the client's own documentation; the matrix records what was seen.

The fetch is a narrow outbound path: https only, no redirects, 5 seconds, 16 KiB, JSON only, no private addresses on
`serve` (unless `MB_ALLOW_PRIVATE_ADDRESSES`), and only for a signed-in person. A fetched document is reused until it
is stale (the document's own cache lifetime, between 5 minutes and 24 hours) and fetched again at the next
authorization.

## 7. Apps that register themselves (DCR)

Some older clients cannot use an address as their identity; they call a registration endpoint instead (Dynamic Client
Registration, RFC 7591). That endpoint exists only while an owner turns the switch **on**, in Connected apps or with
`admin oauth dcr on`. It is **off by default**, and it asks for a recent sign-in to change.

Why it is off: anyone on the internet can register an app with any name, including one that looks like a well-known
product. Nothing about such an app is verified; the consent page says so. The server limits registrations (10 an hour per
address, 500 apps in all) and deletes an app nobody approved within 24 hours, but the risk is the person who approves
a convincing name.

Turn it on only when you need a client that cannot use an address, for a period you choose, and tell people to approve
only what they just started. Turning it off refuses new registrations and new authorizations of self-registered apps;
connections that already exist keep working until they are revoked or disabled.

## 8. Behind a reverse proxy

The OAuth paths are on the same listener as everything else. Besides the paths of the
[admin panel guide](admin-panel.md#10-reverse-proxies-and-which-paths-to-expose), pass:

| Path | What | Who calls it |
|---|---|---|
| `/.well-known/oauth-protected-resource/w/<slug>/mcp` | what protects this workspace and where to sign in | clients |
| `/.well-known/oauth-authorization-server` | the authorization server's metadata | clients |
| `/oauth/authorize` | starts and answers the consent | the person's browser |
| `/oauth/token` | exchanges codes and refresh tokens | clients (including web clients' servers) |
| `/oauth/revoke` | revokes a token | clients |
| `/oauth/register` | self-registration, only while the switch is on | clients |

Rules:

- Do not rewrite, redirect or strip the `/.well-known/` and `/oauth/` paths, and keep the `Host` header as for the rest
  of the server. A client looks for the metadata at the exact addresses above.
- Do not put them behind another sign-in (a single-sign-on gateway, a Cloudflare Access application). The callers are
  clients, not browsers with your session. The consent page takes its own sign-in.
- **CORS is answered by the server.** The metadata documents and `/oauth/token`, `/oauth/revoke` and `/oauth/register`
  allow any origin (without credentials), because browser-based clients call them from their own origin. Do not add
  CORS headers in the proxy; two sets of headers break the browser's check.
- `/oauth/token`, `/oauth/revoke` and `/oauth/register` take no cookies. `/oauth/authorize` and the MCP endpoints still
  refuse a foreign `Origin`.
- If you allow-list paths at the proxy, add the ones above. A proxy that exposes only `/w/` will make every client report
  that it cannot find an authorization server.

Use the original client address (`MB_TRUSTED_PROXIES`, [self-hosting guide](self-hosting.md#11-tls-and-reverse-proxy)):
the limits of these endpoints are per address. Without it, every caller behind the proxy shares one address and the
limits are not enforced per caller.

## 9. On Cloudflare Workers

The Worker serves all of the above on its own address or custom domain. Nothing else is needed except the settings in
the [Cloudflare guide](cloudflare.md#oauth-for-mcp-clients).

The unauthenticated endpoints should be throttled at the edge as well, before the Worker runs. The optional
`EDGE_RATE_LIMIT` binding ([Workers limits](cloudflare-limits.md)) already throttles every request. For finer control,
add a Cloudflare rate-limiting rule (Cloudflare's Web Application Firewall) for the zone of your custom domain:

- Match requests whose URI path starts with `/oauth/` or `/.well-known/`.
- Count by client IP address.
- Choose a threshold above what a client does when it connects (a handful of requests in a few seconds), for example a
  few dozen requests a minute per address, and a block or challenge action for the rest of the period.
- Keep `/oauth/authorize` out of an interactive-challenge action, or the consent page will not load.

How to reach rate-limiting rules, and the plans and limits that apply, is in Cloudflare's own documentation and changes;
check it for your account. A `workers.dev` address has no zone of your own for such a rule, which is one reason to use a
custom domain for a server that web clients reach.

## 10. Lifetimes, expiry, refresh and replay

| What | Lifetime | Notes |
|---|---|---|
| Authorization code | 5 minutes | Single use. A second use of a code revokes the device it made. |
| Consent form | 10 minutes | After that, the person starts again from the app. |
| Access token | 1 hour | Sent as `Authorization: Bearer mbo_…`. |
| Refresh token | 30 days from its issue | Replaced by a new one every time it is used. |
| Device (the connection) | 90 days | Caps the refresh token: after 90 days the person approves again. |
| Self-registered app nobody approved | 24 hours | Deleted. |

- **Expiry.** An expired access token gets a 401. The client refreshes with its refresh token and retries, which a
  person never sees. When the refresh token is expired too, or the device ended, the client asks the person to connect
  again.
- **Refresh.** Each use returns a new access token and a new refresh token, and the old refresh token stops working.
  Real clients sometimes send the same refresh token twice at once; for 30 seconds the second request by the same app
  gets the same pair back, so the app does not lock itself out.
- **Replay.** Any other use of a refresh token that was already replaced is treated as theft: the whole connection is
  revoked (access and refresh token together), a `oauth.replay` row is written, and the answer is `invalid_grant`. The
  person connects again.
- **Everything is one device.** Revoking, disabling the app, disabling the person or deleting the grant ends the whole
  family of tokens at once.
- Tokens are random strings of which the server keeps only a hash. They are never in the audit log and never in the
  process log.

Lifetimes and caps are fixed in this version; they are not settings.

## 11. Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| The client says it cannot find an authorization server, or reports a 404 on discovery | `MB_PUBLIC_URL` is wrong or not reachable from the client's servers; the proxy blocks `/.well-known/`; OAuth is off (`MB_OAUTH` is not `true`) or no sign-in provider is enabled | Open `https://<server>/.well-known/oauth-protected-resource/w/<slug>/mcp` in a browser: it must answer JSON naming the server as `authorization_servers`. Fix the proxy, the public address or the provider. |
| A 401 from the MCP endpoint with a `WWW-Authenticate` header | Normal: it tells the client where to start | Nothing to do. Without the header OAuth is off. |
| The consent page says "not verified" and the name looks like a known product | A self-registered app (DCR) | Deny, unless you just started it. An owner can turn the switch off, or disable the app. |
| "The app could not be verified" | The client's address is not in `MB_OAUTH_CLIENT_HOSTS`, the document could not be fetched in time, is too large, is not valid, or the host is a private address | Check the allow-list and the client's published document. Retry once; an unreachable document is refused, not guessed. |
| "The app asked to return to an address it has not registered" | The return address in the request is not one the app lists | A client fault, or an attack. Nothing was shared and the person was not sent back. Report it to the client's maker. |
| "You have reached the limit of 10 devices" | The person holds 10 live devices | Revoke one at `/account/devices`, then connect again. |
| "This form expired" | The consent page was open for more than ten minutes | Start again from the app. |
| "Self-registered apps are not allowed" | The client registered itself and the switch is off, or was turned off meanwhile | Use a client that identifies itself by address, or have an owner turn the switch on for as long as needed. |
| `invalid_target` (or "resource" refused) | The address the client sends as the resource is not exactly `https://<server>/w/<slug>/mcp` of an existing workspace: wrong slug, a trailing slash, `http`, another host | Use the address from the connect page byte for byte. |
| `access_denied` at the client | The person denied, or has no grant on that workspace | Ask an admin for a grant. |
| `invalid_grant` on refresh | The refresh token expired, was replayed, or the device was revoked | Connect again. Check My devices and the `oauth.replay` rows if it happens repeatedly. |
| The app worked, then 401s everywhere | The device was revoked or expired, the app was disabled, the person was disabled, or the master key changed | My devices; Connected apps; `admin user show`. |
| 429 on `/oauth/*` | A limit of the server (per address, per session or per app) | Wait the time in `Retry-After`. Behind a proxy set `MB_TRUSTED_PROXIES`, or every caller shares one limit. |
| The browser blocks a call to `/oauth/token` (CORS) | The proxy adds or strips CORS headers | Remove its CORS handling for these paths. |
| After moving to the Worker, apps fail and ask to connect again | The export carries the apps and the devices, not the codes and tokens | Expected: people approve once more. |

For other errors see [troubleshooting](troubleshooting.md) and the
[self-hosting guide](self-hosting.md#17-troubleshooting).

## Settings

| Variable | Meaning | Default |
|---|---|---|
| `MB_OAUTH` | `true` turns OAuth on; otherwise every OAuth path answers 404 and device tokens are unaffected | `false` |
| `MB_OAUTH_CLIENT_HOSTS` | comma-separated host names whose apps may be fetched; `*.example.com` for a domain and its subdomains | any public host |

OAuth is served only when `MB_OAUTH` is `true` **and** at least one sign-in provider is enabled. The self-registration
switch is not an environment variable: it is an owner setting in the panel.
