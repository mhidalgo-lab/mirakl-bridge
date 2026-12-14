---
"mirakl-bridge": minor
---

Add the `messages`, `reports` and `accounting` tool groups (ADR-0017). `accounting` is off unless a connection turns it on with `MB_ACCOUNTING=true` or `accounting: true` in `MB_CONFIG`; `whoami` shows `accounting: on|off`.
