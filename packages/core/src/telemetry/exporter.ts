// SPDX-License-Identifier: Apache-2.0
// A small OTLP/HTTP JSON exporter for traces, metrics and logs (ADR-0029). It is the only code that turns records into
// telemetry, so it is also the allow-list: every attribute is built here from a typed field, and every string is
// either a constant of ours, a registered tool name or a value checked against a fixed shape. Exporting never delays
// or fails a tool call: `toolCall` only appends to bounded queues, and a failed export is dropped, not retried.
import type { Clock, Random } from '../context.ts';
import { ErrorCode, faultClass } from '../errors.ts';
import type { Logger } from '../logger.ts';
import { type FetchLike, noRedirects } from '../outbound.ts';
import { TOOL_GROUPS } from '../tool.ts';
import { VERSION } from '../version.ts';
import type { TelemetrySettings, TelemetrySignal } from './settings.ts';
import type { TelemetryObserver, ToolRecord, UpstreamRecord } from './types.ts';

export type TelemetryHostKind = 'stdio' | 'serve' | 'worker';

/** Counters that may outlive one exporter (a Worker shares them between the exporters of an isolate). */
export interface TelemetryTally {
  /** Spans, log records and data points that were not delivered. */
  dropped: number;
  /** Delta temporality: how much of `dropped` has been reported. */
  reported: number;
  /** The signals whose last export failed (one warning per failing streak of each). */
  readonly failing: Set<TelemetrySignal>;
}

export const newTelemetryTally = (): TelemetryTally => ({ dropped: 0, reported: 0, failing: new Set() });

export interface OtlpExporterOptions {
  readonly settings: TelemetrySettings;
  readonly fetch: FetchLike;
  readonly clock: Clock;
  readonly random: Random;
  readonly host: TelemetryHostKind;
  /**
   * `cumulative` for a long-running process (what Prometheus-style back ends expect); `delta` for an exporter that
   * lives one request (a Worker).
   */
  readonly temporality: 'cumulative' | 'delta';
  readonly logger?: Logger;
  readonly tally?: TelemetryTally;
  /** A host's hook to export soon, when a full batch is waiting. */
  readonly onBatchReady?: () => void;
}

export interface OtlpExporter {
  readonly observer: TelemetryObserver;
  /** Exports what is waiting. Never rejects. One export runs at a time; a second call waits for the first. */
  flush(): Promise<void>;
  /** Something was recorded since the last export started. */
  pending(): boolean;
}

export const MAX_QUEUED_SPANS = 2_000;
export const MAX_QUEUED_LOGS = 500;
export const MAX_SERIES = 1_000;
export const BATCH_ITEMS = 200;
export const MAX_EXPORT_BYTES: number = 512 * 1024;

type AttributeValue = string | number;
type Attributes = ReadonlyArray<readonly [string, AttributeValue]>;

interface Point {
  readonly attributes: Attributes;
  count: number;
  sum: number;
  /** Histograms only. */
  buckets: number[];
}

interface Instrument {
  readonly name: string;
  readonly unit: string;
  readonly description: string;
  readonly bounds: readonly number[];
}

/** Bounds of `mcp.server.operation.duration` in the MCP semantic conventions, also used for upstream requests. */
const SECONDS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300];
const TOOL_DURATION: Instrument = {
  name: 'mcp.server.operation.duration',
  unit: 's',
  description: 'Duration of a tool call.',
  bounds: SECONDS,
};
const UPSTREAM_DURATION: Instrument = {
  name: 'mirakl_bridge.upstream.request.duration',
  unit: 's',
  description: 'Time from sending a request to Mirakl to its response headers or failure.',
  bounds: SECONDS,
};
const BUDGET_USE: Instrument = {
  name: 'mirakl_bridge.budget.utilization',
  unit: '1',
  description: "Part of a tool call's upstream request budget that the call used.",
  bounds: [0, 0.25, 0.5, 0.75, 0.9, 1],
};

const OPERATION_RE = /^(?:AUTH|[A-Z]{1,4}\d{1,3})$/;
const TOOL_RE = /^[a-z][a-z0-9_]{0,63}$/;
const METHODS = new Set(['GET', 'POST', 'PUT']);
const CODES: ReadonlySet<string> = new Set(Object.values(ErrorCode));
const GROUPS: ReadonlySet<string> = new Set(TOOL_GROUPS);

const safeCode = (code: string): string => (CODES.has(code) ? code : ErrorCode.Internal);
const statusClass = (status: number | undefined): string =>
  status === undefined || status < 100 || status > 599 ? 'none' : `${Math.floor(status / 100)}xx`;
/** Epoch milliseconds as the nanosecond string OTLP/JSON wants for 64-bit integers. */
const nanos = (ms: number): string => `${Math.max(0, Math.trunc(ms))}000000`;
const seconds = (from: number, to: number): number => Math.max(0, to - from) / 1000;

function keyValues(attributes: Attributes): unknown[] {
  return attributes.map(([key, value]) => ({
    key,
    value:
      typeof value === 'string'
        ? { stringValue: value }
        : Number.isInteger(value)
          ? { intValue: String(value) }
          : { doubleValue: value },
  }));
}

export function createOtlpExporter(options: OtlpExporterOptions): OtlpExporter {
  const { settings, clock, random, logger } = options;
  const tally = options.tally ?? newTelemetryTally();
  const fetch = noRedirects(options.fetch);
  const wants = (signal: TelemetrySignal) => settings.signals.includes(signal);
  const delta = options.temporality === 'delta';
  const scope = { name: 'mirakl-bridge', version: VERSION };

  const hex = (bytes: number) =>
    Array.from(random.bytes(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
  const resource = {
    attributes: keyValues([
      ['service.name', settings.serviceName],
      ['service.version', VERSION],
      ['mirakl_bridge.host', options.host],
      // Cumulative series of two processes must not be mixed; delta points of several isolates add up as they are.
      ...(delta ? [] : ([['service.instance.id', hex(16)]] as const)),
    ]),
  };

  let spans: unknown[] = [];
  let logs: unknown[] = [];
  const series = new Map<string, { instrument: Instrument; point: Point }>();
  let dirty = false;
  let since = clock.now();
  let sending: Promise<void> | undefined;

  function observe(instrument: Instrument, attributes: Attributes, value: number): void {
    const key = `${instrument.name}|${attributes.map(([, v]) => v).join('|')}`;
    let entry = series.get(key);
    if (entry === undefined) {
      if (series.size >= MAX_SERIES) {
        tally.dropped++;
        return;
      }
      entry = {
        instrument,
        point: { attributes, count: 0, sum: 0, buckets: new Array(instrument.bounds.length + 1).fill(0) },
      };
      series.set(key, entry);
    }
    const { point } = entry;
    point.count++;
    point.sum += value;
    let bucket = 0;
    while (bucket < instrument.bounds.length && value > (instrument.bounds[bucket] as number)) bucket++;
    point.buckets[bucket] = (point.buckets[bucket] as number) + 1;
    dirty = true;
  }

  function queue(target: unknown[], max: number, item: unknown): void {
    if (target.length >= max) tally.dropped++;
    else target.push(item);
  }

  function upstreamAttributes(u: UpstreamRecord): Array<readonly [string, AttributeValue]> {
    return [
      ['mirakl_bridge.operation', OPERATION_RE.test(u.operation) ? u.operation : 'other'],
      ['http.request.method', METHODS.has(u.method) ? u.method : '_OTHER'],
      ['mirakl_bridge.http.status_class', statusClass(u.status)],
    ];
  }

  function record(call: ToolRecord): void {
    const tool = TOOL_RE.test(call.tool) ? call.tool : 'other';
    const code = call.errorCode === null ? null : safeCode(call.errorCode);
    const base: Array<readonly [string, AttributeValue]> = [
      ['mcp.method.name', 'tools/call'],
      ['gen_ai.tool.name', tool],
      ['mirakl_bridge.tool.group', GROUPS.has(call.group) ? call.group : 'other'],
      ['mirakl_bridge.outcome', call.outcome],
      ...(code === null ? [] : ([['error.type', code]] as const)),
    ];
    if (wants('metrics')) {
      observe(TOOL_DURATION, base, seconds(call.startedAt, call.endedAt));
      for (const u of call.upstream)
        observe(UPSTREAM_DURATION, upstreamAttributes(u), seconds(u.startedAt, u.endedAt));
      if (call.budgetLimit > 0)
        observe(BUDGET_USE, [['gen_ai.tool.name', tool]], call.budgetUsed / call.budgetLimit);
    }
    const traceId = wants('traces') ? hex(16) : undefined;
    const spanId = traceId === undefined ? undefined : hex(8);
    if (traceId !== undefined) {
      queue(spans, MAX_QUEUED_SPANS, {
        traceId,
        spanId,
        name: `tools/call ${tool}`,
        kind: 2, // SERVER
        startTimeUnixNano: nanos(call.startedAt),
        endTimeUnixNano: nanos(call.endedAt),
        attributes: keyValues([
          ...base,
          ['gen_ai.operation.name', 'execute_tool'],
          ['mirakl_bridge.budget.used', Math.trunc(call.budgetUsed)],
          ['mirakl_bridge.budget.limit', Math.trunc(call.budgetLimit)],
          ['mirakl_bridge.upstream.requests', call.upstream.length],
        ]),
        status: code === null ? {} : { code: 2 },
      });
      for (const u of call.upstream) {
        const failed = u.status === undefined || u.status >= 400;
        queue(spans, MAX_QUEUED_SPANS, {
          traceId,
          spanId: hex(8),
          parentSpanId: spanId,
          name: `mirakl ${OPERATION_RE.test(u.operation) ? u.operation : 'other'}`,
          kind: 3, // CLIENT
          startTimeUnixNano: nanos(u.startedAt),
          endTimeUnixNano: nanos(u.endedAt),
          attributes: keyValues([
            ...upstreamAttributes(u),
            ...(failed ? ([['error.type', statusClass(u.status)]] as const) : []),
          ]),
          status: failed ? { code: 2 } : {},
        });
      }
    }
    if (code !== null && wants('logs')) {
      const server = faultClass(code) === 'server';
      queue(logs, MAX_QUEUED_LOGS, {
        timeUnixNano: nanos(call.endedAt),
        observedTimeUnixNano: nanos(call.endedAt),
        severityNumber: server ? 17 : 13,
        severityText: server ? 'ERROR' : 'WARN',
        body: { stringValue: 'tool call failed' },
        attributes: keyValues([...base, ['mirakl_bridge.error.fault', faultClass(code)]]),
        ...(traceId === undefined ? {} : { traceId, spanId }),
      });
    }
    if (spans.length >= BATCH_ITEMS || logs.length >= BATCH_ITEMS) options.onBatchReady?.();
  }

  /**
   * The metrics documents, each with at most `BATCH_ITEMS` series so that the worst case fits the size limit; a delta
   * exporter starts again from empty. A cumulative one always carries the count of drops, zero included, from its
   * first export on: a counter that first appears above zero is not seen as an increase.
   */
  function takeMetrics(): Array<{ body: unknown; items: number; drops: number }> {
    const undelivered = delta ? tally.dropped - tally.reported : tally.dropped;
    // A delta exporter sends only when it has something new: a count of drops alone would cost a request each time.
    if (delta && !dirty) return [];
    const now = clock.now();
    const times = { startTimeUnixNano: nanos(since), timeUnixNano: nanos(now) };
    const temporality = delta ? 1 : 2;
    const all = [...series.values()];
    const documents: Array<{ body: unknown; items: number; drops: number }> = [];
    for (let at = 0; at === 0 || at < all.length; at += BATCH_ITEMS) {
      const batch = all.slice(at, at + BATCH_ITEMS);
      const byName = new Map<Instrument, unknown[]>();
      for (const { instrument, point } of batch) {
        const points = byName.get(instrument) ?? [];
        points.push({
          ...times,
          attributes: keyValues(point.attributes),
          count: String(point.count),
          sum: point.sum,
          bucketCounts: point.buckets.map(String),
          explicitBounds: instrument.bounds,
        });
        byName.set(instrument, points);
      }
      const metrics: unknown[] = [...byName].map(([i, dataPoints]) => ({
        name: i.name,
        unit: i.unit,
        description: i.description,
        histogram: { aggregationTemporality: temporality, dataPoints },
      }));
      const withDrops = at === 0 && (!delta || undelivered > 0);
      if (withDrops)
        metrics.push({
          name: 'mirakl_bridge.telemetry.dropped',
          unit: '{item}',
          description: 'Spans, log records and data points that could not be delivered.',
          sum: {
            aggregationTemporality: temporality,
            isMonotonic: true,
            dataPoints: [{ ...times, asInt: String(undelivered) }],
          },
        });
      documents.push({
        body: { resourceMetrics: [{ resource, scopeMetrics: [{ scope, metrics }] }] },
        items: batch.length,
        // A delta count of drops that does not arrive is reported again.
        drops: delta && withDrops ? undelivered : 0,
      });
    }
    dirty = false;
    if (delta) {
      series.clear();
      since = now;
      tally.reported = tally.dropped;
    }
    return documents;
  }

  async function send(signal: TelemetrySignal, document: unknown, items: number, drops = 0): Promise<void> {
    // Cumulative points that are lost go out again with the next export; spans and log records do not.
    const lost = signal === 'metrics' && !delta ? 0 : items;
    let problem: number | string;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
    try {
      const body = JSON.stringify(document);
      if (new TextEncoder().encode(body).byteLength > MAX_EXPORT_BYTES) problem = 'too large';
      else {
        const headers: Record<string, string> = {};
        for (const [name, value] of settings.headers) headers[name] = value.reveal();
        headers['Content-Type'] = 'application/json';
        const response = await fetch(`${settings.endpoint}/v1/${signal}`, {
          method: 'POST',
          headers,
          body,
          signal: controller.signal,
        });
        // The answer is not read: nothing in it changes what happens next.
        await response.body?.cancel().catch(() => undefined);
        if (response.status >= 200 && response.status < 300) {
          tally.failing.delete(signal);
          return;
        }
        problem = response.status;
      }
    } catch {
      // The error's own text is left out: it can name the collector's address.
      problem = controller.signal.aborted ? 'timeout' : 'network';
    } finally {
      clearTimeout(timer);
    }
    tally.dropped += lost;
    tally.reported -= drops;
    if (!tally.failing.has(signal)) {
      tally.failing.add(signal);
      logger?.warn('telemetry export failed: data is dropped until the collector answers again', {
        signal,
        problem,
      });
    }
  }

  async function drain(): Promise<void> {
    const takenSpans = spans;
    const takenLogs = logs;
    spans = [];
    logs = [];
    const requests: Promise<void>[] = [];
    // Signals go out together; batches of one signal one after another.
    requests.push(
      (async () => {
        for (let at = 0; at < takenSpans.length; at += BATCH_ITEMS) {
          const batch = takenSpans.slice(at, at + BATCH_ITEMS);
          await send(
            'traces',
            { resourceSpans: [{ resource, scopeSpans: [{ scope, spans: batch }] }] },
            batch.length,
          );
        }
      })(),
      (async () => {
        for (let at = 0; at < takenLogs.length; at += BATCH_ITEMS) {
          const batch = takenLogs.slice(at, at + BATCH_ITEMS);
          await send(
            'logs',
            { resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords: batch }] }] },
            batch.length,
          );
        }
      })(),
    );
    const metrics = wants('metrics') ? takeMetrics() : [];
    requests.push(
      (async () => {
        for (const m of metrics) await send('metrics', m.body, m.items, m.drops);
      })(),
    );
    await Promise.all(requests);
  }

  return {
    observer: {
      toolCall(call) {
        try {
          record(call);
        } catch {
          tally.dropped++;
        }
      },
    },
    pending: () => spans.length > 0 || logs.length > 0 || dirty,
    flush() {
      if (sending !== undefined) return sending;
      sending = drain()
        .catch(() => undefined)
        .finally(() => {
          sending = undefined;
        });
      return sending;
    },
  };
}
