---
name: mirakl-servers
description: Choose which mirakl-bridge MCP server to use when more than one is connected (for example the plugin's local server and a team workspace, or a seller and an operator credential). Use before the first Mirakl tool call of a task whenever tools with the same name come from two or more servers.
---

# Choosing one Mirakl server

Several servers can offer the same tool names: the plugin's own local server, a workspace of a team server, or a second
entry added by hand. Each one is a different credential, and may be a different marketplace. Answers from two of them
must not be mixed.

1. Call `whoami` once on each candidate server (not on every tool call: once per conversation is enough). It shows the
   instance, the role (operator or seller), the connection or workspace and whether the credential works. A server that
   says it is not configured, or whose check fails, is not a candidate.
2. Pick **one** server for the question:
   - the one the user named ("on the staging workspace", "with my shop key") wins;
   - otherwise the one whose role fits: marketplace-wide questions (all shops, shop health) need an operator
     credential, "my orders" of a seller needs that seller's;
   - otherwise, if the candidates are the same instance and role, prefer the team workspace (it is the one the
     organisation manages and audits).
3. If two candidates still fit and they point at **different instances or shops**, ask the user which one. Do not
   guess, and do not query both and merge the results.
4. Say which server and connection the answer comes from, and keep using it for follow-up questions. Ids and `cursor`
   values from one server mean nothing on another.
5. Never send a write tool to a server the user has not named or confirmed for this task.
