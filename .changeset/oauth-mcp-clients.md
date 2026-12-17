---
'mirakl-bridge': minor
---

Team server (`serve` and the Cloudflare Worker): OAuth 2.1 for MCP clients, so claude.ai on the web, the Claude mobile
apps and IDEs can connect with only the workspace address (`https://<server>/w/<slug>/mcp`): the person signs in, approves
the app on a consent page, and the connection appears as a device they can revoke. It uses authorization code with PKCE
(`S256`), resource indicators, protected resource and authorization server metadata, access tokens for one hour and
refresh tokens that rotate on every use (a replayed one revokes the connection). Apps identify themselves by the address
of a client metadata document; Dynamic Client Registration exists but is off until an owner turns it on in the panel.
New settings: `MB_OAUTH` (default `false`: set it to `true` to turn OAuth on, so an upgrade changes nothing by itself) and `MB_OAUTH_CLIENT_HOSTS` (optional allow-list of
hosts whose apps may be fetched). OAuth is served only when a sign-in provider is configured; with none, nothing changes,
and device tokens keep working. New panel screen, Connected apps (`/admin/oauth`), connected apps listed with the
person's devices, and new commands `mirakl-bridge admin oauth clients|disable|enable|dcr`. A database migration (4) adds
the `oauth_clients`, `oauth_codes` and `oauth_tokens` tables. The export format for moving from `serve` to the Worker
is now version 2 and carries the apps and their devices, never codes or tokens: apps connect again after a move. The
reverse proxy must pass `/.well-known/` and `/oauth/`. See the new OAuth guide.
