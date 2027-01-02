---
name: mirakl-setup
description: Set up the mirakl-bridge server when it is not configured. Use when a Mirakl tool or whoami answers that mirakl-bridge is not configured, when the only tool of the mirakl server is whoami and it asks for settings, or when the user asks how to connect the plugin to their marketplace.
---

# Setting up mirakl-bridge

A server without a credential serves only `whoami`, which says what is missing. Nothing can be looked up until the
settings are filled in, and they are filled in by the user, outside the conversation.

1. **Never ask for a key, token or client secret in the conversation**, and do not offer to write one into a file. If
   the user pastes one anyway, do not repeat it; suggest they replace it (rotate it), since it is now in the transcript.
2. For this plugin, the user runs `/plugin configure mirakl-bridge@mirakl-bridge` (or opens `/plugin`, the installed
   plugin, Configure) and sets:
   - **Mirakl instance URL**, for example `https://your-marketplace.mirakl.net`;
   - **Credential role**: `seller` for a shop API key, `operator` for an operator key;
   - **API key**: typed into the masked field, which Claude Code keeps in its credential store. A key already stored
     with `mirakl-bridge keychain store <name> --url <instance>` can be referred to as `keychain:<name>`.
3. Then `/reload-plugins` or a new session, and call `whoami` to check.
4. The plugin takes an API key only. For an operator token or OAuth client, several connections, or a team server, send
   them to the guides: after `npm install -g mirakl-bridge`, `mirakl-bridge config snippet claude-code` (add `--remote`
   for a team server) prints an entry to add by hand, and
   <https://github.com/mhidalgo-lab/mirakl-bridge/blob/main/docs/guide/clients.md> explains each case.
5. To find mistakes in existing client configuration files without showing their contents:
   `mirakl-bridge doctor --clients`.
