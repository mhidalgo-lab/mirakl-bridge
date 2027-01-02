# Connect your MCP client

One page per task. `mirakl-bridge config snippet <client>` prints the entry for a client with placeholders;
add `--remote https://<server>/w/<workspace>/mcp` for a [team server](self-hosting.md). Which formats were checked
against which documentation, and which were tried in the real client: [compatibility](../reference/compatibility.md).

| Client | `<client>` | File |
|---|---|---|
| Claude Code | `claude-code` | a command; or the [plugin](#claude-code-plugin) |
| Claude Desktop | `claude-desktop` | `claude_desktop_config.json` (Settings, Developer, Edit Config) |
| VS Code (GitHub Copilot) | `vscode` | `.vscode/mcp.json`, or "MCP: Open User Configuration" |
| GitHub Copilot CLI | `copilot-cli` | `~/.copilot/mcp-config.json` |
| Cursor | `cursor` | `~/.cursor/mcp.json` or `.cursor/mcp.json` |
| Windsurf | `windsurf` | `~/.config/devin/mcp_config.json` (older releases: `~/.codeium/windsurf/mcp_config.json`) |
| Codex | `codex` | `~/.codex/config.toml` |
| Gemini CLI | `gemini-cli` | `~/.gemini/settings.json` |
| Zed | `zed` | `settings.json` ("zed: open settings file") |

## Local server, on your own computer

1. You need Node.js 24 or later, your instance address and a [credential](configuration.md). Install the program once,
   and again to update it:

   ```sh
   npm install -g mirakl-bridge
   ```

   The entries below start this installed program. Do not use `npx` in a client's entry: the client starts it in the
   open project, and `npx` runs programs that folder brings along (`node_modules/.bin`, `.npmrc`), which then get your
   key. On Windows some programs look for a command in the open folder first: give the full path of `mirakl-bridge.cmd`.
   If the client does not find the command, give its full path too (`command -v mirakl-bridge`).
2. Store the key in your system's keychain so that it is not written in the file:

   ```sh
   mirakl-bridge keychain store shop --url https://<your-marketplace>.mirakl.net
   ```

3. Print the entry and add it to the file in the table:

   ```sh
   mirakl-bridge config snippet codex
   ```

4. Put your instance address in `MB_URL` and `keychain:shop` in place of `<your-shop-api-key>`. In VS Code you can keep
   the `${input:mb-api-key}` prompt instead.
5. Restart the client and ask: *"Run whoami"*.

Codex gives a server 10 seconds to start; if yours takes longer, set `startup_timeout_sec = 60` in the server's table.

## Team server

1. Get the workspace address and a device token from the server's panel (`/account/devices`) or from its administrator.
2. Print the entry:

   ```sh
   mirakl-bridge config snippet cursor --remote https://<server>/w/<workspace>/mcp
   ```

3. Replace `<your-device-token>` with your token. A device token is a password: keep the file out of version control,
   and prefer your client's own way of referring to a variable or a prompt where it has one. Claude Desktop uses the
   `mcp-remote` bridge, a third-party package that `npx` downloads (it has no open project).
4. Check the server itself, without the client (the token is read from a variable, never typed as an argument):

   ```sh
   DEVICE_TOKEN=... mirakl-bridge doctor --server https://<server>/w/<workspace>/mcp --secret-env DEVICE_TOKEN
   ```

With [OAuth](oauth.md) turned on, clients that support it can connect with the address alone, without a token.

## Claude Code plugin

```sh
claude plugin marketplace add mhidalgo-lab/mirakl-bridge
claude plugin install mirakl-bridge@mirakl-bridge
```

In a session, `/plugin configure mirakl-bridge@mirakl-bridge` asks for the instance address, the role and the API key.
The plugin starts the server from its own folder, not from the open project: give `MB_CONFIG` or
`NODE_EXTRA_CA_CERTS`, if your environment sets them, as absolute paths.

Without a key the server starts in setup mode: its only tool, `whoami`, says what is missing. When several Mirakl
servers are connected (say the plugin and a team workspace), a skill makes the assistant pick one and say which.

## When it does not work

```sh
mirakl-bridge doctor --clients
```

reads the client files in their usual places and reports broken files, unknown settings, conflicting settings and keys
written in them. It changes nothing and prints no value from any file. See [troubleshooting](troubleshooting.md).
