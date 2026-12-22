# Troubleshooting

A client that shows no server or no tools: `npx -y mirakl-bridge doctor --clients` checks its configuration file, and
`doctor --server <url>` a team server ([configuration](configuration.md#checking-a-configuration)).

Start with `whoami` (or `npx -y mirakl-bridge doctor`): it shows the instance, the role, how the credential
authenticates, and whether a health call and an authenticated read work.

| Symptom | Likely cause | What to do |
|---|---|---|
| Only `whoami` is offered and it says "not configured" | `MB_URL`, or every credential, is missing from the client's env block | Add `MB_URL` and a credential; restart the client. |
| `stored for another instance` (or kind, or token URL) | The configuration does not match what the key was stored for | `mirakl-bridge keychain check <name>` shows it. If the change is intended, store the key again. |
| `No Secret Service can be reached` | Linux without a D-Bus session or keyring (server, container, WSL), or a client that starts the server without the session variables | Use a variable instead, or pass `DBUS_SESSION_BUS_ADDRESS` in the client's `env` block. |
| Startup waits and then says a keychain tool `did not answer in time` | An unlock or permission prompt is open, or cannot be shown | Unlock the keychain or keyring first, then restart the server. |
| `MB_UPSTREAM_AUTH` | Wrong or revoked key/token; OAuth client from another environment | Check the credential. For OAuth, a client from another environment is refused exactly like a wrong secret: set `MB_OAUTH_TOKEN_URL` to the token endpoint of the instance's environment (`auth-dev`, `auth-preprod`, `auth-test` or `auth`, all `https://<host>.mirakl.net/oauth/token`). A non-production instance is not always on `auth-test`. |
| `MB_UPSTREAM_FORBIDDEN` | The credential's role may not call this API (e.g. a shop key on an operator API) | Check `MB_ROLE`; use an operator connection for marketplace-wide questions. |
| `MB_ROLE_UNSUPPORTED` | An operator-only tool or filter on a seller connection | Leave the argument out, or pick an operator connection (`connection`). |
| `MB_NOT_FOUND` for an order id | It is a commercial id, belongs to another shop, or does not exist | Try `commercial_id`; seller credentials only see their own orders. |
| Shipments "could not be read" | Multi-shipment is not enabled on the instance or not allowed for the credential | Use `get_order` lines (shipped dates) instead. |
| `MB_UPSTREAM_RATE_LIMITED` or slow answers | Mirakl call-frequency limits | Lower `MB_CONCURRENCY`, ask narrower questions, wait. |
| `MB_UPSTREAM_REJECTED` | Mirakl refused a parameter (too many ids, bad date range, unknown code) | Read the hint; narrow the filters. |
| Redirect reported | `MB_URL` points at the back office or an old host | Use the API host; the server never follows redirects. |
| Error report "is a binary file" | The import produced a spreadsheet report | Download it from the back office. |
| `MB_SHOP_NOT_GRANTED` (team server) | The request names a shop outside the shop list of your grant; nothing was sent to Mirakl | Ask for a shop on your list, or ask an administrator to change your grant (`grant update --shop-ids`). |
| `MB_QUOTA_EXCEEDED` (team server) | A daily or monthly quota on your access to the workspace is used up, or fewer Mirakl requests are left than the tool may make; nothing was sent to Mirakl | Wait for the reset time given (UTC), use a narrower tool, or ask an administrator to raise the quota. |
| `MB_RATE_LIMITED` (team server) | A limit of the server: yours (per device or per person) or the Mirakl credential's, shared by everyone who uses it. The result names the limit and when to retry | Wait the time given; ask narrower questions. A 429 over HTTP says the same with `Retry-After`. |

Connecting claude.ai, a phone or an IDE with OAuth (a client that cannot find the authorization server, a consent page
that says the app is not verified, a device limit)? See [Connecting with OAuth, troubleshooting](oauth.md#11-troubleshooting).

Running the team server, or an error that arrives as an HTTP status (`MB_UNAUTHENTICATED`, `MB_HOST_REFUSED`, …)? See the
[self-hosting guide, troubleshooting](self-hosting.md#17-troubleshooting).
