# Troubleshooting

Start with `whoami` (or `npx -y mirakl-bridge doctor`): it shows the instance, the role, how the credential
authenticates, and whether a health call and an authenticated read work.

| Symptom | Likely cause | What to do |
|---|---|---|
| Only `whoami` is offered and it says "not configured" | `MB_URL` is not set in the client's env block | Add `MB_URL` and a credential; restart the client. |
| `MB_UPSTREAM_AUTH` | Wrong or revoked key/token; OAuth client from another environment | Check the credential. For OAuth, a client from another environment is refused exactly like a wrong secret: set `MB_OAUTH_TOKEN_URL` to the token endpoint of the instance's environment (`auth-dev`, `auth-preprod`, `auth-test` or `auth`, all `https://<host>.mirakl.net/oauth/token`). A non-production instance is not always on `auth-test`. |
| `MB_UPSTREAM_FORBIDDEN` | The credential's role may not call this API (e.g. a shop key on an operator API) | Check `MB_ROLE`; use an operator connection for marketplace-wide questions. |
| `MB_ROLE_UNSUPPORTED` | An operator-only tool or filter on a seller connection | Leave the argument out, or pick an operator connection (`connection`). |
| `MB_NOT_FOUND` for an order id | It is a commercial id, belongs to another shop, or does not exist | Try `commercial_id`; seller credentials only see their own orders. |
| Shipments "could not be read" | Multi-shipment is not enabled on the instance or not allowed for the credential | Use `get_order` lines (shipped dates) instead. |
| `MB_UPSTREAM_RATE_LIMITED` or slow answers | Mirakl call-frequency limits | Lower `MB_CONCURRENCY`, ask narrower questions, wait. |
| `MB_UPSTREAM_REJECTED` | Mirakl refused a parameter (too many ids, bad date range, unknown code) | Read the hint; narrow the filters. |
| Redirect reported | `MB_URL` points at the back office or an old host | Use the API host; the server never follows redirects. |
| Error report "is a binary file" | The import produced a spreadsheet report | Download it from the back office. |
