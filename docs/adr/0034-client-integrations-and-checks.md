# ADR-0034: Client snippets, setup mode, and `doctor` checks of client files and team servers

- Status: accepted
- Date: 2026-12-22

## Context

Setting up a client is where most mistakes happen: each product has its own file and key names, a server that fails to
start shows little, and `doctor` only sees the environment it is run in, not what the client will pass.

## Decision

**Snippets (P8-06).** `config snippet <client>` covers `claude-code`, `claude-desktop`, `cursor`, `vscode`, `windsurf`,
`codex`, `copilot-cli`, `gemini-cli` and `zed`. A new option, `--remote [<workspace url>]`, prints the team-server form.
The remote builders are the panel's (`@mirakl-bridge/admin-ui/snippets`), so the two cannot differ; the panel gains the
same clients. Snippets hold placeholders only. The workspace address must be `https` (or loopback `http`) with the path
of a workspace, because it is pasted into a shell command. Each format's source and date are in
`docs/reference/compatibility.md`.

**Setup mode.** A stdio server with `MB_URL` and no credential at all now starts and serves only the setup `whoami`,
where it used to exit with a configuration error. Every other setting is checked first, as if a key were there, so another mistake is still fatal. It applies to every stdio user. Nothing is sent anywhere. `doctor` and every other configuration
mistake behave as before. The plugin's API key option becomes optional, so that a plugin without a key reaches this
mode (Claude Code does not start a server whose required option is unset). No new setting.

**`doctor --clients` (P8-04).** Reads the known configuration files of the clients above, per system, plus the project
files of the folder it runs in, and reports on the entries that run mirakl-bridge or point at a team server: broken
JSON or TOML, unknown settings, deprecated ones (a list in `checks/entries.ts`, empty today), conflicting settings,
keys and tokens written in the file, unsafe addresses. Read only, no network, no value from a file is printed. Exit 1
when there is a problem; warnings (a key in the file) do not fail. It does not load the MB_* environment or check a
connection.

**`doctor --server <url> [--secret-env NAME | --secret-stdin]`.** A new outbound path of the CLI, only to the address
given: `/healthz`, the two OAuth metadata documents and, with a workspace address and a device token, the MCP
`initialize` and `tools/list` calls. https (http for loopback only), `outboundFetch` (no redirects), 15 s per request,
64 KiB (4 MiB for MCP answers). No tool is called, so nothing reaches the marketplace. The token comes from a named
variable or standard input: there is no new setting, and no token found in a client file is ever used. Exit 0 only when
everything checked is right.

Plain `doctor` keeps its behaviour and exit codes. It used to ignore extra arguments; an unknown one now exits 2.

## Consequences

- One more runtime dependency of the CLI, `smol-toml` (BSD-3-Clause, no dependencies of its own), to read Codex's file.
- The client formats and file places are facts about other products that change without notice. A wrong place means a
  file is silently not checked. VS Code profiles, a Windows client seen from WSL and clients not listed are not read.
