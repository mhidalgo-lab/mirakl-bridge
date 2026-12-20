---
"mirakl-bridge": minor
---

Experimental opt-in writes on the team server (ADR-0024). They are off by default and need `MB_WRITES=true` and `MB_WRITES_EXPERIMENTAL=true` for the deployment, plus `writes` on the workspace, the grant and the device token. A person approves each change on the panel page `/account/approvals/<id>` (the page shows the exact change and needs a recent sign-in) or, when the workspace policy is `client`, in the client. Approved writes are limited per grant and per server and day (`MB_WRITE_LIMIT_GRANT`, `MB_WRITE_LIMIT_DEPLOYMENT`, `MB_WRITE_PRICE_CHANGE_PCT`), every step leaves an audit row of kind `write` (names and ids, never values), and the request is sent only after its intent row is written. The database gains migration 5.
