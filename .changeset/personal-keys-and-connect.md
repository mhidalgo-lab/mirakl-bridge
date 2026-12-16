---
'mirakl-bridge': minor
---

Team server: a new workspace mode, `personal` (bring your own key). Each person with a grant stores their own Mirakl key
at `/account/keys` (or an admin does it with `PUT /admin/api/v1/workspaces/<id>/grants/<user>/key`); it is checked
against the instance when saved, sealed like any credential, and used only for that person's calls. A person without a
key gets `MB_WORKSPACE_UNAVAILABLE` with a hint to store one. The panel's account area also gets a connect page per
workspace with settings for Claude Code, Claude Desktop, VS Code, Cursor and Windsurf and a one-time device token,
a list of your own device tokens to revoke, and your own sessions.
