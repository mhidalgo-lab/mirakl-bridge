---
"mirakl-bridge": minor
---

More security events are logged: a refused panel role, CSRF token, `Host` or `Origin`, a refused admin token of a known
person, a successful MCP authentication that calls no tool, and an OAuth token refresh (an audit row per device and
hour). Refusals are throttled and the next line counts what was held back; a known person also gets an audit row. New setting `MB_AUDIT_LOG=true` (`serve`, `admin`, Worker) writes every audit row to
standard error too, as a second copy for your log system (ADR-0040).
