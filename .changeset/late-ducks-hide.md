---
'mirakl-bridge': patch
---

Hardening found by fuzzing: untrusted-data marker look-alikes written with invisible characters, other dashes or
full-width letters are neutralised; OAuth codes, tokens and client secrets are redacted from log text; a client
metadata address whose host a URL parser reads as an IPv4 address, or cannot read at all, is refused.
