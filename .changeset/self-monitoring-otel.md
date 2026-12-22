---
'mirakl-bridge': minor
---

Add opt-in self-monitoring: with `MB_OTEL=true` and `MB_OTEL_ENDPOINT`, stdio, `serve` and the Cloudflare Worker send
OTLP/HTTP (JSON) traces, metrics and logs about tool calls and Mirakl requests. Off by default; no argument values,
identifiers, marketplace text or secrets are sent. See docs/guide/observability.md.
