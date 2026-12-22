# ADR-0029: Self-monitoring with OpenTelemetry (Phase 8)

- Status: accepted
- Date: 2026-12-22

## Context

Operators want to see tool calls, Mirakl request counts, budget use and errors, and to alert on them (P8-07). The
server so far sent nothing anywhere except to Mirakl, its authentication server, identity providers and OAuth client
metadata hosts. Telemetry is a new way out, and what a tool call handles (marketplace text, ids, people, keys) must
not take it.

## Decision

**Off unless `MB_OTEL=true`.** Settings: `MB_OTEL`, `MB_OTEL_ENDPOINT`, `MB_OTEL_HEADERS`, `MB_OTEL_SIGNALS`,
`MB_OTEL_TIMEOUT_MS`, `MB_OTEL_INTERVAL_MS` (not on Workers), `MB_OTEL_SERVICE_NAME`, on stdio, `serve` and the
Worker. The standard `OTEL_*` variables are not read, not even as fallbacks once the switch is on: an ambient
`OTEL_EXPORTER_OTLP_HEADERS` holds another system's key, which would be sent to whatever endpoint we used.

**Our own exporter, not the OpenTelemetry JavaScript SDK.** We need one kind of span tree, three histograms, a
counter and one log record, encoded as OTLP/HTTP JSON and sent with `fetch`. The SDK brings several packages per
signal and is built around registered providers and timers that live with the process, which does not fit per-request
exports on Workers or AGENTS.md rule 3; it would add dependencies, bundle size and start-up CPU to every host, on or
off. The cost: no gRPC, no protobuf, no automatic instrumentation, and following the encoding ourselves.

**Core records, one exporter turns records into telemetry.** `buildMcpServer` takes an optional `TelemetryObserver`
and hands it one `ToolRecord` per tool call; the upstream client and the token exchange report each request to a
recorder on the `ToolContext`. The record types have no field for a value, URL, id or text. The exporter
(`packages/core/src/telemetry/`, web runtime) is the only encoder, so it is the allow-list
(docs/guide/observability.md lists every name). Names follow the MCP semantic conventions (development status) where
they apply: `tools/call <tool>`, `mcp.method.name`, `gen_ai.tool.name`, `error.type`, `mcp.server.operation.duration`
and its buckets. Server and client addresses are left out although the HTTP conventions ask for them.

**No workspace, user or connection identifier**, not even a pseudonymous one: a stable pseudonym still singles out a
team's activity for whoever reads the telemetry, the audit log already answers "who", and cardinality stays bounded
by our own catalogue.

**A new outbound path** (amends AGENTS.md rule 7): POST to the configured endpoint only, `https` (plain `http` to
loopback only), no redirects followed, a timeout, bounded queues and request size, the response not read, no retries.
A failed export is dropped and counted. A tool call never waits for an export and never fails because of one. The
endpoint is the operator's configuration, so a private address is allowed (a collector usually is one).

**Per host.** stdio and `serve` keep one exporter, export on an unreferenced timer and once more on the way out
(cumulative temporality, what Prometheus-style back ends expect). The Worker makes an exporter per request and hands
its export to `waitUntil` (delta temporality); the isolate keeps only the count of dropped items and whether the last
export failed.

**Worker limits (amends ADR-0020).** One invocation may now make 3 more subrequests (one per signal). They are
reserved in both derivations whether or not telemetry is on, so switching it on never changes which tools are served.
The results do not change: Free stays at 5 upstream requests per call and 4 for a write tool, Paid at its values.
The CPU cost of encoding is not part of the derivation and is not measured on a deployed Worker.

## Consequences

Public contracts added: the settings above and the exported names. `AppDeps` gains the optional `telemetry`,
`ToolContext` the optional `telemetry`, `BuildServerOptions` the optional `telemetry`. Delta metrics from concurrent
Worker requests can be dropped as out of order by a delta to cumulative conversion (documented in the guide).
Requests refused before a tool handler are not counted. THREAT_MODEL T63 and T64.
