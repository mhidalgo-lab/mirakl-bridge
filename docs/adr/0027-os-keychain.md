# ADR-0027: Keys in the OS keychain for local use

- Status: accepted (adds a second form of secret reference to ADR-0011)
- Date: 2026-12-22

## Context

A stdio user puts a Mirakl key in the MCP client's configuration file, in plain text, where it gets copied, synced and
backed up. Every desktop system has a store for this. Node has no API for it; the choice is a native dependency or the
system's own tools.

## Decision

**Tools, no dependency** (owner decision). Only the local CLI (`apps/cli`) uses them.

| System | Store | Tool | How the secret goes in |
|---|---|---|---|
| macOS | login keychain (generic password) | `/usr/bin/security` | `security -i`, the command on standard input (`-w` on the command line would show in the process list) |
| Windows | Credential Manager (generic, this machine only) | Windows PowerShell under `%SystemRoot%`, calling `CredReadW`/`CredWriteW`/`CredDeleteW` | standard input; the script is a constant sent as `-EncodedCommand` |
| Linux | Secret Service | `secret-tool` in a system folder | `secret-tool store`, standard input |

A tool is started by absolute path, without a shell, with a 60 second timeout, a 64 KiB output cap, a fixed working
folder and an environment holding only what it needs to find the user's session (no `MB_*` value, no `PATH`; on Windows
the runtime adds the standard system variables itself). Its output is classified into our own errors and never passed
on. After a store the item is read back, because not every tool reports a failed write.

**Commands.** `mirakl-bridge keychain store <name> --url <instance> [--kind api-key|token|oauth-client-secret]
[--token-url <url>] [--secret-env NAME]`, `keychain check <name>`, `keychain delete <name>`. The secret is typed at a
hidden prompt, piped, or read from a named variable; never an argument, never printed (not even its last characters).

**Reference.** Where a configuration expects a secret (`MB_API_KEY`, `MB_TOKEN`, `MB_OAUTH_CLIENT_SECRET`; `apiKey`,
`token`, `oauth.clientSecret` in `MB_CONFIG`, written there or held in a referenced variable), the value
`keychain:<name>` names a stored item. No new variable, so "exactly one credential" and the unknown-setting check are
unchanged. A configuration without a reference starts no process.

**Binding.** An item holds the secret together with the normalised instance address, the kind of credential and, for an
OAuth client secret, the token URL (base64url of a small JSON object, at most 2560 bytes, the Windows limit). The secret
is released only when the connection names the same three. A reference is refused while `MB_TEST_ENDPOINT` is set, since
that would send the key elsewhere.

## Consequences

- Editing a configuration file cannot send a stored key to another server. It is not a defence against code running as
  the same user: such code can ask the store itself (macOS trusts the `security` tool that made the item; Windows and an
  unlocked Secret Service give any process of the user its items).
- Headless Linux, containers and most WSL setups have no Secret Service; they keep using variables. WSL uses the Linux
  side, not Windows Credential Manager.
- Restricted PowerShell (constrained language mode) blocks the Windows path.
- A locked store may show an unlock prompt while the client waits for the server to start.
- The team server does not use this; it has its own sealed storage (ADR-0018).

## Alternatives considered

A native keychain module: compiled code in the supply chain and per-platform builds for one feature. A new variable per
secret (`MB_API_KEY_KEYCHAIN`): three more names and new combinations to refuse. Binding checked only by name: an edited
`url` would receive the key.
