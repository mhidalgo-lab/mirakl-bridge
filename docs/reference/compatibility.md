# OAuth client compatibility

Which MCP clients connect to a team server with OAuth ([guide](../guide/oauth.md), [ADR-0023](../adr/0023-oauth-for-mcp-clients.md)),
and what was checked. The matrix is the deliverable of task P5-08. A row says what was tried on which date with which
version; it is not a promise about later versions of a client.

"Registration" is how the client identifies itself: **CIMD** (its client id is an `https` address of a document the
server fetches) or **DCR** (it registers through `/oauth/register`, which exists only while an owner has turned the
switch on). "Connects" means discovery, sign-in, consent and a first tool call worked. "Refresh" means the client got a
new access token with its refresh token after the first one expired. "Revoke" means that revoking the device in the
panel made the client's next call fail and ask to connect again.

Result values: `ok`, `fails (note)`, `n/a`, `to verify` (not yet checked). Real clients are checked by the maintainer
(owner decision 4 of [phase 5](../pending-decisions/phase-5.md)); until a row has a date, it has not been checked.

| Client | Version | Registration | Connects | Refresh | Revoke | Notes | Checked on |
|---|---|---|---|---|---|---|---|
| claude.ai (web) | to verify | to verify | to verify | to verify | to verify | The client's servers call the token endpoint: needs a public `MB_PUBLIC_URL`. | to verify |
| Claude mobile (iOS and Android) | to verify | to verify | to verify | to verify | to verify | Uses the connectors added on claude.ai; add there first. | to verify |
| Claude Desktop | to verify | to verify | to verify | to verify | to verify | | to verify |
| Claude Code | to verify | to verify | to verify | to verify | to verify | | to verify |
| VS Code | to verify | to verify | to verify | to verify | to verify | | to verify |
| Cursor | to verify | to verify | to verify | to verify | to verify | | to verify |
| MCP Inspector | to verify | to verify | to verify | to verify | to verify | | to verify |
| MCP TypeScript SDK client (automated, e2e suite) | `@modelcontextprotocol/client` 2.4.0 | CIMD | automated (e2e/oauth) | automated (e2e/oauth) | automated (e2e/oauth) | Runs in CI against `serve`, the fake identity provider and the fake marketplace. | 2026-12-17 |

## What the automated row covers

The OAuth end-to-end suite uses the MCP TypeScript SDK's own client. It discovers the protected resource and the
authorization server, authorizes through the real consent page (signing in with the fake identity provider), calls
tools, refreshes its tokens, and is revoked.
It shows that the server follows the specification as that SDK reads it. It does not show that any product behaves
the same; that is what the other rows are for. The SDK version in the row is the one pinned in the root `package.json`
(`devDependencies`); change the row when the dependency changes.

## How to check a real client

You need a team server that the client can reach (for claude.ai and the mobile apps: from the internet, over `https`), a
sign-in provider, a workspace and a person with a grant. A throwaway workspace on the invented marketplace of
`pnpm smoke:serve` or a Worker deployment on a test instance is enough; a check needs no real marketplace data.

1. Note the client's name and exact version (its About page or `--version`).
2. Add the workspace address `https://<server>/w/<slug>/mcp` as a custom connector or remote MCP server, with no client
   id or secret.
3. **Registration.** On the consent page, read what it says about the app. "From <address>" means the client used CIMD.
   "Registered on this server, not verified" means DCR: the client only got there because the self-registration switch
   was on. Record which. If the client could not connect with the switch off, record that too: it is the finding most
   worth having.
4. **Connects.** Approve, then ask the assistant to run `whoami` and one read tool.
5. **Refresh.** Wait for the access token to expire (one hour), or let the client sit idle for that long, and call a tool
   again. It must work without the person approving again. Look in My devices: the device stays, and its last use moves.
6. **Revoke.** Revoke the device in `/account/devices` and call a tool. The call must fail, and the client must offer to
   connect again rather than loop. Connect once more to be sure that works.
7. Record anything odd: which addresses the client fetched, a consent page that looked wrong, a client that needs a
   particular path through the proxy.

For `serve` on a laptop, a tunnel can give a web client a public address; use a throwaway sign-in and workspace and
delete both afterwards.

## How to record a result

Edit the row of the client in the table above, in the same pull request or a small one of its own:

- **Version**: the exact version you ran.
- **Registration**: `CIMD` or `DCR`.
- **Connects, Refresh, Revoke**: `ok`, or `fails (short reason)`.
- **Notes**: constraints a person who sets this up would want to know (a host to allow in `MB_OAUTH_CLIENT_HOSTS`, a
  path to pass through the proxy, a known bug in the client).
- **Checked on**: the date, in `YYYY-MM-DD`.

Write facts about the clients, in your own words. Do not paste tokens, codes or client secrets, and do not name any
company, instance or marketplace that is not a public client product. A failure that comes from this server goes in an
issue and into the matrix as `fails (see issue)`; the guide's [troubleshooting table](../guide/oauth.md#11-troubleshooting)
is where its fix belongs.

## Running the automated suite

```sh
pnpm install
pnpm test                 # unit, in-memory MCP, stdio and OAuth end-to-end suites
```

The suite is part of the normal test run and needs no network access: the identity provider, the marketplace and the
client metadata host are all on loopback. If the row above and the suite disagree, the suite is right and the row is
stale.
