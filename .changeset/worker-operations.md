---
"mirakl-bridge": minor
---

New admin commands for running the team server on Cloudflare: `admin export` and `admin import-sql` move a `serve` database to a Worker with its secrets re-wrapped under the Worker's master key, `admin init --remote` creates the first owner from a one-time setup code read on standard input, and `admin key status` shows the Worker's scheduled master-key rotation.
