# Self-monitoring with OpenTelemetry

mirakl-bridge can send traces, metrics and logs about itself to an OTLP/HTTP collector of yours. It is **off by
default** and nothing is sent unless you set `MB_OTEL=true` (decision: [ADR-0029](../adr/0029-self-monitoring-opentelemetry.md)).
It works with `mirakl-bridge` over stdio, with `serve` and on the Cloudflare Worker.

## Setup

| Setting | Default | What |
|---|---|---|
| `MB_OTEL` | `false` | The switch. Without it the other `MB_OTEL_*` settings are ignored. |
| `MB_OTEL_ENDPOINT` | none, required | Base URL of the collector's OTLP/HTTP receiver. `/v1/traces`, `/v1/metrics` and `/v1/logs` are appended. `https` only; plain `http` only to `127.0.0.1`, `localhost` or `[::1]`. No credentials, query or fragment. |
| `MB_OTEL_HEADERS` | none | `name=value,name2=value2`, values percent-encoded (`Authorization=Bearer%20abc`). Treated as secrets. |
| `MB_OTEL_SIGNALS` | `traces,metrics,logs` | Which signals to send. |
| `MB_OTEL_TIMEOUT_MS` | `5000` (100 to 10000) | Time limit of one export. |
| `MB_OTEL_INTERVAL_MS` | `10000` (1000 to 300000) | How often stdio and `serve` export. Not a Worker setting. |
| `MB_OTEL_SERVICE_NAME` | `mirakl-bridge` | `service.name`. |

The standard `OTEL_EXPORTER_OTLP_*` and `OTEL_SERVICE_NAME` variables are **not** read: settings left in the
environment for other software never switch telemetry on, change where it goes or add their API keys to it.

- **stdio:** set the variables in the `env` block of your MCP client. Logs stay on stderr; nothing extra goes to
  stdout. What is waiting is sent when the client closes the server (at most `MB_OTEL_TIMEOUT_MS`); a client that
  kills the process outright loses it.
- **serve:** set them in the server's environment. The last records are sent on shutdown.
- **Worker:** set `MB_OTEL` and `MB_OTEL_ENDPOINT` as `vars`, and `MB_OTEL_HEADERS` with
  `wrangler secret put MB_OTEL_HEADERS`. After a request that called a tool, the Worker sends at most one request per
  signal through `waitUntil`. They count as subrequests: the Free preset has room for two, so with all three signals
  asked for it sends traces and metrics and no log records, and telemetry is served before the query cache
  ([limits](cloudflare-limits.md#telemetry)). They also use some CPU time, which has not been measured on a deployed
  Free-plan Worker: if you hit the limit, send fewer signals.

The exporter speaks OTLP/HTTP with JSON encoding (not gRPC, not protobuf), so the receiver must accept
`application/json`; the OpenTelemetry Collector's `otlp` receiver does.

## What is exported

Only what is listed here. Never argument values, order, shop or product ids, people, emails, workspaces, tokens,
instance hosts, URLs, error messages or any text from the marketplace.

**Resource:** `service.name`, `service.version`, `mirakl_bridge.host` (`stdio`, `serve`, `worker`), and
`service.instance.id` (random per process; not on the Worker).

**Traces**, one per tool call:

| Span | Kind | Attributes |
|---|---|---|
| `tools/call <tool>` | server | `mcp.method.name`, `gen_ai.tool.name`, `gen_ai.operation.name`, `mirakl_bridge.tool.group`, `mirakl_bridge.outcome` (`ok`, `error`, `input_required`), `error.type` (our `MB_*` code), `mirakl_bridge.budget.used`, `mirakl_bridge.budget.limit`, `mirakl_bridge.upstream.requests` |
| `mirakl <operation>` (child, one per request) | client | `mirakl_bridge.operation` (`OR11`, ..., `AUTH`), `http.request.method`, `mirakl_bridge.http.status_class` (`2xx` to `5xx`, `none`), `error.type` (the status class) |

The duration of a child span ends when the response headers arrive. Trace context sent by a client is not used.

**Metrics** (histograms unless said otherwise):

| Name | Unit | Attributes |
|---|---|---|
| `mcp.server.operation.duration` | s | the tool span's `mcp.method.name`, `gen_ai.tool.name`, group, outcome, `error.type` |
| `mirakl_bridge.upstream.request.duration` | s | operation, method, status class |
| `mirakl_bridge.budget.utilization` | 1 | `gen_ai.tool.name` (used / limit of the call's upstream budget) |
| `mirakl_bridge.telemetry.dropped` (sum) | items | none; stdio and `serve` send it from the start, as 0 |

Temporality is cumulative from stdio and `serve`, delta from the Worker.

**Logs:** one record per failed tool call: body `tool call failed`, severity `WARN` (or `ERROR` for a fault of this
server), the attributes of the tool span plus `mirakl_bridge.error.fault` (`caller`, `upstream`, `server`), and the
trace and span ids. The server's own process log is not forwarded.

Span and metric names follow the OpenTelemetry MCP semantic conventions where they fit; those conventions are still
in development and may change. Not covered: requests refused before a tool runs (authentication, rate limits,
unknown tools), prompts, resources, the panel, the admin API and scheduled jobs. The audit log covers those.

## Known limits

- Plain `http` is accepted only to loopback. A collector reached over a network, a Docker Compose service such as
  `http://otel-collector:4318` included, needs `https` (or a sidecar that shares the server's loopback).
- Refused requests (authentication, rate limits, quotas, unknown tools) are not counted; the audit log has them.
- A call that runs as an [MCP Task](../adr/0030-mcp-tasks.md) is recorded once, when its work ends, with the outcome the
  tool returned. A report that is cancelled or runs out of time while reading can still answer with notes about the
  missing sections, and is then `ok`, as in the audit log.
- A call answered from the [query cache](../adr/0025-query-cache.md) shows no upstream request for what was cached.

## When the collector is slow or away

Telemetry never delays or fails a tool call. Queues are bounded (2000 spans, 500 log records, 1000 metric series),
a request carries at most 200 spans, log records or metric series and 512 KiB, redirects are not followed, and a failed export is
**dropped, not retried**. One warning is logged per failing streak, and `mirakl_bridge.telemetry.dropped` counts what
was lost (on the Worker, per isolate). Cumulative metrics lose nothing: the next export carries the totals.

## Collector and Prometheus

A minimal collector for metrics:

```yaml
receivers:
  otlp:
    protocols:
      http:
        endpoint: 127.0.0.1:4318
processors:
  delta_to_cumulative: {} # only needed for the Worker; older releases call it deltatocumulative
exporters:
  prometheus:
    endpoint: 0.0.0.0:9464
service:
  pipelines:
    metrics:
      receivers: [otlp]
      processors: [delta_to_cumulative]
      exporters: [prometheus]
```

For a collector reached over the network, give the receiver TLS and authentication. Add `traces` and `logs`
pipelines to your tracing and log stores.

**Worker metrics are approximate.** Concurrent requests send delta points for the same series, and a delta to
cumulative conversion drops points that arrive out of order. For exact counts from a Worker, derive them from the
traces (for example with the collector's span metrics connector).

## Dashboard and alerts

[`observability/grafana-dashboard.json`](observability/grafana-dashboard.json) is a Grafana dashboard for a Prometheus
data source. The queries use Prometheus' usual translation of OTLP names (dots become underscores, units and `_total`
are appended) and `job` = the service name; adjust them if your pipeline translates differently.

```yaml
groups:
  - name: mirakl-bridge
    rules:
      - alert: MiraklBridgeToolErrors
        # More than 10% of calls fail for a reason that is not the caller's.
        expr: |
          sum(rate(mcp_server_operation_duration_seconds_count{job="mirakl-bridge",error_type=~"MB_UPSTREAM_.*|MB_INTERNAL|MB_WRITE_OUTCOME_UNKNOWN"}[10m]))
            / sum(rate(mcp_server_operation_duration_seconds_count{job="mirakl-bridge"}[10m])) > 0.1
        for: 10m
      - alert: MiraklBridgeCredentialsRefused
        expr: sum(increase(mcp_server_operation_duration_seconds_count{job="mirakl-bridge",error_type=~"MB_UPSTREAM_AUTH|MB_UPSTREAM_FORBIDDEN"}[15m])) > 0
      - alert: MiraklBridgeRateLimited
        expr: sum(rate(mirakl_bridge_upstream_request_duration_seconds_count{job="mirakl-bridge",mirakl_bridge_http_status_class="4xx"}[10m])) > 0.2
        for: 10m
      - alert: MiraklBridgeBudgetExhausted
        expr: sum(increase(mcp_server_operation_duration_seconds_count{job="mirakl-bridge",error_type="MB_BUDGET_EXHAUSTED"}[1h])) > 5
      - alert: MiraklBridgeSlow
        expr: |
          histogram_quantile(0.95, sum by (le) (rate(mcp_server_operation_duration_seconds_bucket{job="mirakl-bridge"}[15m]))) > 30
        for: 15m
      - alert: MiraklBridgeTelemetryDropped
        expr: sum(increase(mirakl_bridge_telemetry_dropped_total{job="mirakl-bridge"}[15m])) > 0
```

**A new series is not an increase.** `increase()` and `rate()` need an earlier sample, so the first events of a series
that did not exist yet (the first failure with a given tool and code since the process started) are not counted: an
alert on a rare error, such as refused credentials, can stay silent until it happens again. Alert on the log records
too if every occurrence matters. The dropped counter does not have this limit on stdio and `serve`, which export it as
0 from the start; on the Worker it does.

The status class does not tell HTTP 429 from other 4xx answers; calls that failed because of it carry
`error_type="MB_UPSTREAM_RATE_LIMITED"`. There is no alert for "no data": stdio servers are often not running.
