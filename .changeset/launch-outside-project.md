---
"mirakl-bridge": minor
---

Security: an open project folder could run its own program with your Mirakl credentials. MCP clients start a server in
the open project, and `npx` runs what that folder brings along (`node_modules/.bin`, `.npmrc`). The plugin now starts
the server from its own folder, `config snippet` prints entries that start the installed program, and `doctor --clients`
warns about npx. Only the entry for Claude Desktop with a team server still uses npx, for `mcp-remote`.

**Change the entries you have by hand:** run `npm install -g mirakl-bridge`, then use `mirakl-bridge` as the command,
without `npx`, `-y` and the package name in the arguments (or print the entry again with
`mirakl-bridge config snippet <client>`). In Claude Code: `claude mcp remove mirakl`, then add it again.
`mirakl-bridge doctor --clients` finds the entries that need it. Update the plugin to get its new start.

With the plugin, a relative path in `MB_CONFIG` or `NODE_EXTRA_CA_CERTS` no longer points into the project: give an
absolute path.
