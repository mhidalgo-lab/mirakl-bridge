# ADR-0040: A second copy of the audit log as log lines; no tamper evidence

- Status: accepted
- Date: 2026-12-24

## Context

The audit log is a table in the server's own database. Whoever can write the database can change it, and it is on the
same machine as the server (OWASP ASVS 16.4.2 and 16.4.3). Operators already have a place that collects a service's
standard error. A setting name is public contract (ADR-0035).

## Decision

**`MB_AUDIT_LOG`** (boolean, default `false`), for `serve`, the local `admin` commands and the Worker. With it on, every
audit row that is stored is also written as one JSON line on standard error (Workers Logs on the Worker):
`{"ts":…,"level":"info","msg":"audit","at":…,"kind":…,"action":…,"outcome":…,…}`.

- The fields are the row's columns, with ids as they are stored. The token's row id is `authId`, because the logger
  redacts any field named like a token. A row holds no argument value, upstream text, secret or address, so neither does
  its line. The sequence number is not included.
- Every row is copied, whichever code wrote it (appended alone, or in the same transaction as a change), after it is
  stored. A row that was not stored leaves no line. A failure to write the line never fails the write.
- `MB_LOG_LEVEL` does not apply to these lines: the copy must not disappear when the log is made quieter.
- Field names and layout are log text, which ADR-0035 does not freeze. The setting's name is frozen.
- No OTLP log export of audit rows: the telemetry export (ADR-0029) keeps carrying no ids.

**Tamper evidence (a hash chain over the rows) is not built. This is an accepted risk.** A chain kept in the same
database can be recomputed by whoever can rewrite the rows, so it only helps against somebody who cannot also keep the
chain's head somewhere else. Shipping the rows off the machine covers the same need with less: the operator's log system
holds a copy the database's writer cannot change. A chain would also serialise every audit insert (each needs the
previous hash) across processes and isolates, at a cost on D1. It is reconsidered if an operator needs evidence that
stands without a second system.

## Consequences

- With the setting off (the default) there is one copy, as before.
- The lines carry no sequence number: the copy alone cannot show that a line is missing.
- A local `admin` command writes the lines of its rows to its own terminal's standard error, not to the collector of the
  running service. Those rows are in the copy only if the operator captures that output.
- The copy is as protected as the system that receives it. A line lost between the process and that system is not
  noticed by the server.
- The operator of the host can still turn the setting off or stop the collection; the copy is not evidence against the
  host's own operator (threat model T18).
- The log volume grows by about one line per tool call.
