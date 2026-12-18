---
"mirakl-bridge": patch
---

The team server now writes audit rows for prompt requests and argument completion, not only tool calls (names only, never what was typed). Resources only describe the tools and API codes you are served. In stdio mode, one request of the call budget stays back for the OAuth token exchange, as on the team server, so `whoami` names the tools this hides. The shop-review prompt no longer promises contact details and plans a seller connection without operator-only tools; `whoami` no longer suggests setting `MB_TOOLS` or `MB_GROUPS` on a team server and no longer lists operator-only tools as a gap for a seller connection.
