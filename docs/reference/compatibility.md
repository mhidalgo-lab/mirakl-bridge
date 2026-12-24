# Client compatibility

## Configuration formats

The format each snippet (`mirakl-bridge config snippet <client>`, and the panel's connect page) follows, the public
documentation it was taken from and when. "Real client" is whether the maintainer tried the entry in the product:
`to verify` until then. The automated tests only check that each entry parses and that `doctor --clients` accepts it.

| Client | Local (stdio) form | Remote form | Source | Read on | Real client |
|---|---|---|---|---|---|
| Claude Code | `claude mcp add ... -- npx -y mirakl-bridge` | `claude mcp add --transport http` with `--header` | <https://code.claude.com/docs/en/mcp> | 2026-12-22 | to verify |
| Claude Desktop | `mcpServers`, `command`, `args`, `env` | the third-party `mcp-remote` bridge | <https://modelcontextprotocol.io/docs/develop/connect-local-servers> (local), <https://www.npmjs.com/package/mcp-remote> (remote; not re-read) | 2026-12-22 | to verify |
| VS Code (Copilot) | `servers`, `type: "stdio"`, `inputs` | `servers`, `type: "http"`, `url`, `headers` | <https://code.visualstudio.com/docs/agents/reference/mcp-configuration>. That page calls this format the one of a harness to be removed in February 2027 and recommends the `mcpServers` form (`.mcp.json`, or Copilot CLI's file): use `copilot-cli` there | 2026-12-22 | to verify |
| GitHub Copilot CLI | `mcpServers`, `type: "local"`, `tools` | `type: "http"`, `url`, `headers`, `tools` | <https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers> | 2026-12-22 | to verify |
| Cursor | `mcpServers`, `command`, `args`, `env` | `mcpServers`, `url`, `headers` | <https://cursor.com/docs/context/mcp> (redirected to <https://docs.grok.com/build/agents-window/mcp> when read) | 2026-12-22 | to verify |
| Windsurf | `mcpServers`, `command`, `args`, `env` | `mcpServers`, `serverUrl`, `headers` | <https://docs.devin.ai/windsurf/plugins/cascade/mcp.md> (Windsurf's documentation now lives there; its pages disagree on the file's folder) | 2026-12-22 | to verify |
| Codex | `[mcp_servers.<name>]`, `command`, `args`, `.env` table | `url`, `http_headers` | <https://learn.chatgpt.com/docs/extend/mcp> | 2026-12-22 | to verify |
| Gemini CLI | `mcpServers`, `command`, `args`, `env` | `httpUrl`, `headers` | <https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md> | 2026-12-22 | to verify |
| Zed | `context_servers`, `command`, `args`, `env` | `context_servers`, `url`, `headers` | <https://zed.dev/docs/ai/mcp> (the settings file's folder per system is not stated there) | 2026-12-22 | to verify |

The Claude Code plugin was probed with Claude Code 2.1.354 on 2026-12-22 for one thing: an option that is required and
unset keeps the server from starting, and an optional unset one reaches it as an empty string. That is why the plugin's
API key is optional. The rest of the plugin flow is to verify.

## OAuth client compatibility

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
| MCP TypeScript SDK client (automated) | `@modelcontextprotocol/client` 2.4.0 | CIMD, and DCR with a confidential client | ok (`packages/http-app/test/e2e/oauth-sdk-client.test.ts`) | ok (same file) | ok (same file) | Runs in `pnpm test`, in process against the app, the fake identity provider and the fake marketplace; the Worker project runs it on D1 too. The SDK accepts only `https` client metadata addresses, so the loopback `http` test-mode addresses are covered by the server's own tests. | 2026-12-17 |

### What the automated row covers

`packages/http-app/test/e2e/oauth-sdk-client.test.ts` uses the MCP TypeScript SDK's own client
(`StreamableHTTPClientTransport` with an `OAuthClientProvider`, and the `auth()` helper). The SDK does the work a
client does; the test plays the person (sign in with the fake identity provider, read the consent page, approve) and
the clock. It checks that:

- an unauthenticated call gets a 401 whose `WWW-Authenticate` points to the protected resource metadata, and the SDK
  follows it: resource metadata, authorization server metadata, then registration by client metadata document (no
  `/oauth/register` request) with PKCE `S256` and the `resource` parameter;
- after approval the SDK exchanges the code, lists tools and calls `whoami` and `search_orders` against the fake
  marketplace;
- when the access token has expired (the server clock moves an hour) the SDK refreshes on its own after the 401 and the
  call goes through;
- two SDK instances refreshing with the same refresh token at once get the same new pair, and the old refresh token
  used after the 30 second grace window is refused and revokes the family;
- revoking the refresh token (RFC 7009) or the device in storage makes the next call fail with `UnauthorizedError`,
  and the SDK drops its tokens and asks to connect again;
- with the owner's DCR switch off the SDK cannot register; with it on, a confidential client (`client_secret_basic`)
  registers, connects and refreshes, a wrong secret is refused, and turning the switch off leaves connected clients
  working but closes registration.

`apps/worker/test/oauth.test.ts` runs the same core flow on the Worker under workerd with D1: the Worker's own boot
(`MB_OAUTH`, the OIDC variables, migration 4), sign-in through the fake identity provider, authorize, consent, token,
an MCP call, refresh with grace, replay and revocation, driven over plain HTTP. The Worker project also runs the SDK
suite and the OAuth flow and token suites on D1.

It shows that the server follows the specification as that SDK reads it. It does not show that any product behaves
the same; that is what the other rows are for. The SDK version in the row is the one pinned in the root `package.json`
(`devDependencies`); change the row when the dependency changes.

### How to check a real client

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

### How to record a result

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

### Running the automated suite

```sh
pnpm install
pnpm test                 # unit, in-memory MCP, stdio and OAuth end-to-end suites
pnpm exec vitest run packages/http-app/test/e2e                 # the SDK client suite alone
pnpm exec vitest run --project worker apps/worker/test/oauth.test.ts   # the Worker flow under workerd
```

The suite is part of the normal test run and needs no network access: the identity provider, the marketplace and the
client metadata host are all on loopback. If the row above and the suite disagree, the suite is right and the row is
stale.
