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
where it used to exit with a configuration error. Nothing is sent anywhere. `doctor` and every other configuration
mistake behave as before. The plugin's API key option becomes optional, so that a plugin without a key reaches this
mode (Claude Code does not start a server whose required option is unset). No new setting.
