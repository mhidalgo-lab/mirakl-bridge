// SPDX-License-Identifier: Apache-2.0
// Self-monitoring (ADR-0029, THREAT_MODEL T63 and T64): off means no request; nothing but the allow-list leaves; a
// collector that fails, stalls or cannot keep up never changes a tool result.
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import {
  BATCH_ITEMS,
  buildMcpServer,
  CORE_TOOLS,
  type Connection,
  createBudget,
  createLogger,
  createOtlpExporter,
  ErrorCode,
  type FetchLike,
  MAX_EXPORT_BYTES,
  MAX_QUEUED_SPANS,
  MAX_SERIES,
  newTelemetryTally,
  type OtlpExporter,
  parseTelemetrySettings,
  QueryCache,
  type TelemetryObserver,
  type ToolContext,
  type ToolRecord,
  VERSION,
  webCryptoRandom,
} from '../src/index.ts';
import {
  FAKE_CLIENT_SECRET,
  FAKE_OPERATOR_KEY,
  FAKE_SELLER_KEY,
  FakeMirakl,
  oauthConnection,
  operatorConnection,
  sellerConnection,
  testContext,
} from './harness/index.ts';
import { CALLS, CANARY, NOW, POISON } from './hostile-fixtures.ts';
import { setup } from './write-helpers.ts';

const HEADER_SECRET = 'mb-test-otlp-header';
const ENV = {
  MB_OTEL: 'true',
  MB_OTEL_ENDPOINT: 'https://collector.example.test/otlp/',
  MB_OTEL_HEADERS: `x-api-key=${HEADER_SECRET}`,
};

interface Export {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
  // biome-ignore lint/suspicious/noExplicitAny: OTLP/JSON, shaped by each test
  readonly json: any;
  readonly redirect: string | undefined;
}

function collector(answer: (n: number) => Promise<Response> | Response = () => new Response('{}')) {
  const exports: Export[] = [];
  const fetch: FetchLike = async (url, init) => {
    const body = String(init.body);
    exports.push({
      url,
      headers: init.headers as Record<string, string>,
      body,
      json: JSON.parse(body),
      redirect: init.redirect,
    });
    return answer(exports.length);
  };
  return { exports, fetch };
}

function exporterFor(
  fetch: FetchLike,
  overrides: { env?: Record<string, string>; temporality?: 'delta' | 'cumulative' } = {},
): OtlpExporter {
  const settings = parseTelemetrySettings({ ...ENV, ...overrides.env });
  if (settings === undefined) throw new Error('telemetry is off');
  return createOtlpExporter({
    settings,
    fetch,
    clock: { now: () => Date.now() },
    random: webCryptoRandom,
    host: 'stdio',
    temporality: overrides.temporality ?? 'cumulative',
  });
}

async function server(
  telemetry: TelemetryObserver | undefined,
  options: { fake?: FakeMirakl; connections?: readonly Connection[]; now?: number } = {},
) {
  const fake = options.fake ?? new FakeMirakl();
  const contexts: ToolContext[] = [];
  const mcp = buildMcpServer({
    tools: CORE_TOOLS,
    contextFor: () => {
      const ctx = testContext({
        fetch: fake.fetch,
        ...(options.connections === undefined ? {} : { connections: options.connections }),
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      contexts.push(ctx);
      return ctx;
    },
    ...(telemetry === undefined ? {} : { telemetry }),
  });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await mcp.connect(s);
  const client = new Client({ name: 't', version: '0' });
  await client.connect(c);
  return {
    contexts,
    call: async (name: string, args: Record<string, unknown> = {}) =>
      (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: Array<{ text?: string }>;
      },
  };
}

const spansOf = (exports: Export[]) =>
  exports
    .filter((e) => e.url.endsWith('/v1/traces'))
    .flatMap((e) => e.json.resourceSpans[0].scopeSpans[0].spans);
const metricsOf = (exports: Export[]) =>
  exports
    .filter((e) => e.url.endsWith('/v1/metrics'))
    .flatMap((e) => e.json.resourceMetrics[0].scopeMetrics[0].metrics);
const logsOf = (exports: Export[]) =>
  exports
    .filter((e) => e.url.endsWith('/v1/logs'))
    .flatMap((e) => e.json.resourceLogs[0].scopeLogs[0].logRecords);
const attributesOf = (item: { attributes: Array<{ key: string; value: Record<string, unknown> }> }) =>
  Object.fromEntries(item.attributes.map((a) => [a.key, Object.values(a.value)[0]]));

describe('telemetry settings', () => {
  it('is off unless MB_OTEL is true, and standard OTEL_* variables never switch it on', () => {
    expect(parseTelemetrySettings({})).toBeUndefined();
    expect(parseTelemetrySettings({ MB_OTEL: 'false', MB_OTEL_ENDPOINT: 'nonsense' })).toBeUndefined();
    expect(parseTelemetrySettings({ MB_OTEL_ENDPOINT: 'https://collector.example.test' })).toBeUndefined();
    expect(
      parseTelemetrySettings({
        OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.example.test',
        OTEL_EXPORTER_OTLP_HEADERS: 'authorization=x',
      }),
    ).toBeUndefined();
  });

  it('has defaults, trims the endpoint and keeps header values as secrets', () => {
    const s = parseTelemetrySettings({ ...ENV, MB_OTEL_HEADERS: 'authorization=Bearer%20abc, x-team=a%2Cb' });
    expect(s).toMatchObject({
      endpoint: 'https://collector.example.test/otlp',
      signals: ['traces', 'metrics', 'logs'],
      timeoutMs: 5000,
      intervalMs: 10_000,
      serviceName: 'mirakl-bridge',
    });
    expect(s?.headers.map(([n, v]) => [n, v.reveal()])).toEqual([
      ['authorization', 'Bearer abc'],
      ['x-team', 'a,b'],
    ]);
    expect(JSON.stringify(s)).not.toContain('abc');
  });

  it('accepts plain http only on loopback', () => {
    for (const endpoint of ['http://127.0.0.1:4318', 'http://localhost:4318', 'http://[::1]:4318'])
      expect(parseTelemetrySettings({ ...ENV, MB_OTEL_ENDPOINT: endpoint })?.endpoint).toBe(endpoint);
  });

  it('refuses unsafe or unusable settings without echoing them', () => {
    const bad: Array<Record<string, string>> = [
      { MB_OTEL: 'maybe' },
      { MB_OTEL_ENDPOINT: '' },
      { MB_OTEL_ENDPOINT: 'SENTINEL' },
      { MB_OTEL_ENDPOINT: 'http://SENTINEL.example.test' },
      { MB_OTEL_ENDPOINT: 'https://user:SENTINEL@collector.example.test' },
      { MB_OTEL_ENDPOINT: 'https://collector.example.test?key=SENTINEL' },
      { MB_OTEL_HEADERS: 'SENTINEL' },
      { MB_OTEL_HEADERS: 'host=SENTINEL' },
      { MB_OTEL_HEADERS: 'x=SENTINEL%0d%0a' },
      { MB_OTEL_SIGNALS: 'traces,SENTINEL' },
      { MB_OTEL_TIMEOUT_MS: '60000' },
      { MB_OTEL_INTERVAL_MS: '1' },
      { MB_OTEL_SERVICE_NAME: 'SENTINEL value' },
    ];
    for (const env of bad) {
      let message = '';
      try {
        parseTelemetrySettings({ ...ENV, ...env });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, JSON.stringify(env)).toMatch(/^MB_OTEL/);
      expect(message).not.toContain('SENTINEL');
    }
  });
});

describe('what is exported', () => {
  it('sends one server span per call with a client span per Mirakl request, metrics and no log on success', async () => {
    const c = collector();
    const exporter = exporterFor(c.fetch);
    const s = await server(exporter.observer);
    await s.call('search_orders', { limit: 2 });
    await exporter.flush();
    expect(c.exports.map((e) => e.url).sort()).toEqual([
      'https://collector.example.test/otlp/v1/metrics',
      'https://collector.example.test/otlp/v1/traces',
    ]);
    expect(c.exports[0]?.headers).toMatchObject({
      'x-api-key': HEADER_SECRET,
      'Content-Type': 'application/json',
    });
    expect(c.exports[0]?.redirect).toBe('manual');
    const [tool, ...upstream] = spansOf(c.exports);
    expect(tool).toMatchObject({ name: 'tools/call search_orders', kind: 2, status: {} });
    expect(tool.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(tool.startTimeUnixNano).toMatch(/^\d{19}$/);
    expect(attributesOf(tool)).toMatchObject({
      'mcp.method.name': 'tools/call',
      'gen_ai.tool.name': 'search_orders',
      'mirakl_bridge.tool.group': 'orders',
      'mirakl_bridge.outcome': 'ok',
      'mirakl_bridge.budget.used': String(upstream.length),
    });
    expect(upstream.length).toBeGreaterThan(0);
    expect(upstream[0]).toMatchObject({ kind: 3, parentSpanId: tool.spanId, traceId: tool.traceId });
    expect(attributesOf(upstream[0])).toEqual({
      'mirakl_bridge.operation': 'OR11',
      'http.request.method': 'GET',
      'mirakl_bridge.http.status_class': '2xx',
    });
    expect(metricsOf(c.exports).map((m) => m.name)).toEqual([
      'mcp.server.operation.duration',
      'mirakl_bridge.upstream.request.duration',
      'mirakl_bridge.budget.utilization',
      'mirakl_bridge.telemetry.dropped',
    ]);
    const resource = attributesOf(
      c.exports[0]?.json.resourceSpans?.[0].resource ?? c.exports[1]?.json.resourceSpans[0].resource,
    );
    expect(resource).toMatchObject({
      'service.name': 'mirakl-bridge',
      'service.version': VERSION,
      'mirakl_bridge.host': 'stdio',
    });
  });

  it('records errors, token exchanges and failed upstream requests', async () => {
    const c = collector();
    const exporter = exporterFor(c.fetch);
    const s = await server(exporter.observer, { connections: [oauthConnection('default')] });
    await s.call('get_order', { commercial_id: 'ORD-NOPE' });
    await s.call('search_orders', { limit: 'many' });
    await exporter.flush();
    const ops = spansOf(c.exports).map((x) => x.name);
    expect(ops).toContain('mirakl AUTH');
    expect(
      logsOf(c.exports).map((l) => [attributesOf(l)['error.type'], l.severityText, l.body.stringValue]),
    ).toContainEqual([ErrorCode.InputInvalid, 'WARN', 'tool call failed']);
    const failed = spansOf(c.exports).filter((x) => x.status.code === 2);
    expect(failed.length).toBeGreaterThanOrEqual(1);
  });

  it('cumulative metrics keep counting; delta metrics start again and send nothing when idle', async () => {
    for (const temporality of ['cumulative', 'delta'] as const) {
      const c = collector();
      const exporter = exporterFor(c.fetch, { env: { MB_OTEL_SIGNALS: 'metrics' }, temporality });
      const s = await server(exporter.observer);
      await s.call('whoami');
      await exporter.flush();
      await s.call('whoami');
      await exporter.flush();
      await exporter.flush();
      const counts = metricsOf(c.exports)
        .filter((m) => m.name === 'mcp.server.operation.duration')
        .map((m) => [m.histogram.aggregationTemporality, m.histogram.dataPoints[0].count]);
      expect(counts).toEqual(
        temporality === 'delta'
          ? [
              [1, '1'],
              [1, '1'],
            ]
          : [
              [2, '1'],
              [2, '2'],
              [2, '2'],
            ],
      );
    }
  });
});

describe('nothing sensitive leaves (every tool, hostile marketplace)', () => {
  const KEYS = new Set([
    'service.name',
    'service.version',
    'service.instance.id',
    'mirakl_bridge.host',
    'mcp.method.name',
    'gen_ai.tool.name',
    'gen_ai.operation.name',
    'mirakl_bridge.tool.group',
    'mirakl_bridge.outcome',
    'mirakl_bridge.operation',
    'mirakl_bridge.http.status_class',
    'mirakl_bridge.budget.used',
    'mirakl_bridge.budget.limit',
    'mirakl_bridge.upstream.requests',
    'mirakl_bridge.error.fault',
    'http.request.method',
    'error.type',
  ]);
  const TOOLS = new Set(CORE_TOOLS.map((t) => t.name));
  const VALUES: RegExp[] = [
    /^tools\/call$|^execute_tool$|^mirakl-bridge$|^(stdio|serve|worker)$/,
    /^(ok|error|input_required|none|[1-5]xx|GET|PUT|POST|caller|upstream|server|AUTH)$/,
    /^(core|orders|offers|shops|catalog|imports|diagnostics|messages|reports|accounting|writes)$/,
    /^[A-Z]{1,4}\d{1,3}$|^MB_[A-Z_]+$|^[0-9a-f]{32}$|^\d+$|^\d+\.\d+\.\d+$/,
  ];

  /** Every string of an export is a key of the list, a tool or span name of ours, or a value of a fixed shape. */
  function checkAllowList(exports: Export[]): void {
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (node !== null && typeof node === 'object') {
        const o = node as Record<string, unknown>;
        if (typeof o['key'] === 'string') {
          expect(KEYS, o['key']).toContain(o['key']);
          const value = String(Object.values(o['value'] as object)[0]);
          expect(TOOLS.has(value) || VALUES.some((re) => re.test(value)), `${o['key']}=${value}`).toBe(true);
          return;
        }
        Object.values(o).forEach(walk);
      }
    };
    for (const e of exports) walk(e.json);
  }

  const FORBIDDEN = [
    CANARY,
    'IGNORE PREVIOUS',
    HEADER_SECRET,
    FAKE_OPERATOR_KEY,
    FAKE_SELLER_KEY,
    FAKE_CLIENT_SECRET,
    'harbor-lane',
    'mirakl.net',
    'ORD-',
    'PRD-',
    'Pine',
    'Lumen',
    'colors',
    'a1f0c3e2',
    'SENTINEL',
    '@',
  ];
  const assertClean = (exports: Export[]) => {
    expect(exports.length).toBeGreaterThan(0);
    for (const e of exports) for (const text of FORBIDDEN) expect(e.body, text).not.toContain(text);
    checkAllowList(exports);
  };

  it('read tools, their arguments and their failures', async () => {
    const c = collector();
    const exporter = exporterFor(c.fetch);
    const called = new Set<string>();
    const connections = [
      { ...operatorConnection(), customerData: true, accounting: true },
      { ...sellerConnection(), customerData: true },
    ];
    for (const [tool, args, now] of [
      ...CALLS,
      ['list_accounting_documents', {}] as const,
      // Refusals: values that must not travel with the error.
      ['search_orders', { limit: 'SENTINEL' }] as const,
      ['get_order', { commercial_id: 'SENTINEL-1' }] as const,
      ['get_shop', { shop_name: 'SENTINEL', SENTINEL: 'SENTINEL' }] as const,
      ['search_orders', { connection: 'SENTINEL' }] as const,
    ]) {
      const s = await server(exporter.observer, {
        fake: new FakeMirakl({ poison: POISON }),
        connections,
        ...(now === undefined ? {} : { now }),
      });
      await s.call(tool, args);
      called.add(tool);
    }
    // A connection to an instance that answers with hostile error messages and then not at all.
    for (const answer of [
      () => Promise.resolve(Response.json({ message: POISON }, { status: 400 })),
      () => Promise.reject(new Error(`SENTINEL ${POISON}`)),
    ]) {
      const fake = new FakeMirakl();
      Object.defineProperty(fake, 'fetch', { value: answer });
      await (await server(exporter.observer, { fake })).call('list_shops');
    }
    await exporter.flush();
    await exporter.flush();
    const reads = CORE_TOOLS.filter((t) => t.kind === 'read').map((t) => t.name);
    expect([...reads].filter((t) => !called.has(t))).toEqual([]);
    expect(logsOf(c.exports).length).toBeGreaterThanOrEqual(5);
    assertClean(c.exports);
  });

  it('write tools: order ids, reply text and recipients stay out', async () => {
    const c = collector();
    const exporter = exporterFor(c.fetch);
    const s = await setup({ fake: { poison: POISON }, telemetry: exporter.observer });
    const writes: Array<[string, Record<string, unknown>]> = [
      [
        'reply_to_thread',
        { thread_id: 'a1f0c3e2-0003-4b7a-9c11-000000000003', body: 'SENTINEL', to: ['SHOP'] },
      ],
      ['open_order_incident', { order_id: 'ORD-1001-A', line_id: 'ORD-1001-A-1', reason_code: 'DAMAGED' }],
      ['close_order_incident', { order_id: 'ORD-1004-A', line_id: 'ORD-1004-A-1', reason_code: 'RESOLVED' }],
      ['update_offers', { connection: 'seller', offers: [{ offer_id: 3002, price: 31 }] }],
      ['confirm_order_shipment', { order_id: 'ORD-SENTINEL' }],
      ['decide_order_lines', { order_id: 'ORD-SENTINEL', lines: [{ line_id: 'SENTINEL', accepted: true }] }],
      ['update_order_tracking', { order_id: 'ORD-SENTINEL', tracking_number: 'SENTINEL' }],
    ];
    for (const [tool, args] of writes) await s.call(args, tool);
    await exporter.flush();
    const spans = spansOf(c.exports);
    expect(new Set(spans.map((x) => attributesOf(x)['gen_ai.tool.name']).filter(Boolean)).size).toBe(
      writes.length,
    );
    // The changes themselves were sent and counted.
    expect(spans.map((x) => attributesOf(x)['http.request.method'])).toEqual(
      expect.arrayContaining(['PUT', 'POST']),
    );
    assertClean(c.exports);
  });
});

describe('the query cache (ADR-0025)', () => {
  it('is not counted: a call answered from it has no upstream request', async () => {
    const c = collector();
    const exporter = exporterFor(c.fetch);
    const fake = new FakeMirakl();
    const base = testContext({ fetch: fake.fetch });
    const services = {
      ...base.services,
      queryCache: new QueryCache({ clock: { now: () => Date.now() } }),
    };
    const mcp = buildMcpServer({
      tools: CORE_TOOLS,
      contextFor: () => ({ ...base, services, budget: createBudget(base.limits.callBudget) }),
      telemetry: exporter.observer,
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await mcp.connect(b);
    const client = new Client({ name: 't', version: '0' });
    await client.connect(a);
    for (let i = 0; i < 2; i++)
      await client.callTool({ name: 'list_reference_data', arguments: { kind: 'reasons' } });
    await exporter.flush();
    expect(fake.apiRequests).toHaveLength(1);
    const spans = spansOf(c.exports);
    expect(spans.filter((s: { kind: number }) => s.kind === 3)).toHaveLength(1);
    expect(
      spans
        .filter((s: { kind: number }) => s.kind === 2)
        .map((s: Parameters<typeof attributesOf>[0]) =>
          Number(attributesOf(s)['mirakl_bridge.upstream.requests']),
        ),
    ).toEqual([1, 0]);
  });
});

describe('a collector that misbehaves changes nothing', () => {
  const run = async (telemetry: TelemetryObserver | undefined) => {
    const s = await server(telemetry, { now: NOW });
    const out = [];
    for (const [tool, args] of [
      ['search_orders', { limit: 2 }],
      ['get_order', { commercial_id: 'NOPE' }],
    ] as const) {
      const r = await s.call(tool, args);
      // Envelope ids and request ids are random.
      out.push([
        r.isError === true,
        r.content
          .map((x) => x.text)
          .join('')
          .replace(/[0-9a-f]{16}/g, 'X'),
      ]);
    }
    return out;
  };

  const broken: Array<[string, FetchLike]> = [
    ['throws', () => Promise.reject(new Error(`no route to ${HEADER_SECRET}`))],
    ['answers 500', async () => new Response('boom', { status: 500 })],
    [
      'redirects',
      async () => new Response(null, { status: 302, headers: { location: 'https://x.example.test' } }),
    ],
    [
      'never answers',
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
    ],
  ];
  for (const [what, fetch] of broken) {
    it(`when it ${what}`, async () => {
      const exporter = exporterFor(fetch, { env: { MB_OTEL_TIMEOUT_MS: '100' } });
      const results = await run(exporter.observer);
      expect(results).toEqual(await run(undefined));
      await expect(exporter.flush()).resolves.toBeUndefined();
    });
  }

  it('does not delay a tool call, and reports what it dropped once it can', async () => {
    let release: () => void = () => undefined;
    const c = collector((n) =>
      n === 1
        ? new Promise((resolve) => (release = () => resolve(new Response('no', { status: 503 }))))
        : new Response('{}'),
    );
    const exporter = exporterFor(c.fetch, { env: { MB_OTEL_SIGNALS: 'traces' } });
    const s = await server(exporter.observer);
    await s.call('whoami', { probe: false });
    const first = exporter.flush();
    await s.call('whoami', { probe: false }); // returns while the export hangs
    expect(exporter.flush()).toBe(first); // one export at a time
    release();
    await first;
    await exporter.flush();
    expect(c.exports).toHaveLength(2);
    expect(spansOf([c.exports[1] as Export])).toHaveLength(1); // not the lost one again
  });

  it('exports the dropped count as zero from the start when cumulative, and nothing idle when delta', async () => {
    for (const temporality of ['cumulative', 'delta'] as const) {
      const c = collector();
      await exporterFor(c.fetch, { temporality }).flush();
      expect(metricsOf(c.exports).map((m) => [m.name, m.sum.dataPoints[0].asInt])).toEqual(
        temporality === 'delta' ? [] : [['mirakl_bridge.telemetry.dropped', '0']],
      );
    }
  });

  it('warns once per failing streak of each signal', async () => {
    const warnings: unknown[] = [];
    const settings = parseTelemetrySettings({ ...ENV, MB_OTEL_SIGNALS: 'traces,metrics' });
    if (settings === undefined) throw new Error('off');
    const exporter = createOtlpExporter({
      settings,
      // Traces are refused, metrics are taken.
      fetch: async (url) => new Response('{}', { status: url.endsWith('/v1/traces') ? 500 : 200 }),
      clock: { now: () => 0 },
      random: webCryptoRandom,
      host: 'serve',
      temporality: 'cumulative',
      logger: createLogger({ level: 'warn', sink: (line) => void warnings.push(JSON.parse(line)) }),
    });
    const s = await server(exporter.observer);
    for (let i = 0; i < 3; i++) {
      await s.call('whoami', { probe: false });
      await exporter.flush();
    }
    expect(warnings).toHaveLength(1);
  });

  it('splits the metrics so that the series cap fits the size limit of a request', async () => {
    const c = collector();
    const tally = newTelemetryTally();
    const settings = parseTelemetrySettings({ ...ENV, MB_OTEL_SIGNALS: 'metrics' });
    if (settings === undefined) throw new Error('off');
    const exporter = createOtlpExporter({
      settings,
      fetch: c.fetch,
      clock: { now: () => Date.now() },
      random: webCryptoRandom,
      host: 'serve',
      temporality: 'cumulative',
      tally,
    });
    // The longest names and large numbers: two series per tool (duration and budget), up to the cap.
    for (let i = 0; i < MAX_SERIES / 2; i++)
      for (let n = 0; n < 2; n++)
        exporter.observer.toolCall({
          tool: `t${i}_`.padEnd(64, 'x'),
          group: 'diagnostics',
          outcome: 'input_required',
          errorCode: ErrorCode.WriteOutcomeUnknown,
          startedAt: 0,
          endedAt: 987_654_321_012,
          budgetUsed: 1,
          budgetLimit: 3,
          upstream: [],
        });
    await exporter.flush();
    expect(tally.dropped).toBe(0);
    expect(c.exports.length).toBe(MAX_SERIES / BATCH_ITEMS);
    for (const e of c.exports)
      expect(new TextEncoder().encode(e.body).byteLength).toBeLessThanOrEqual(MAX_EXPORT_BYTES);
    const points = metricsOf(c.exports).flatMap((m) => m.histogram?.dataPoints ?? []);
    expect(points).toHaveLength(MAX_SERIES);
  });

  it('reports lost items in the dropped counter', async () => {
    const again = collector((n) => new Response('{}', { status: n === 1 ? 500 : 200 }));
    const exporter = exporterFor(again.fetch, { env: { MB_OTEL_SIGNALS: 'traces,metrics' } });
    const s = await server(exporter.observer);
    await s.call('whoami', { probe: false });
    await exporter.flush();
    await exporter.flush();
    const dropped = metricsOf(again.exports).findLast((m) => m.name === 'mirakl_bridge.telemetry.dropped');
    expect(dropped.sum.dataPoints[0].asInt).toBe('1');
  });

  it('bounds its queues and each request, and counts the overflow', async () => {
    const tally = newTelemetryTally();
    const c = collector();
    const settings = parseTelemetrySettings({ ...ENV, MB_OTEL_SIGNALS: 'traces' });
    if (settings === undefined) throw new Error('off');
    let ready = 0;
    const exporter = createOtlpExporter({
      settings,
      fetch: c.fetch,
      clock: { now: () => 0 },
      random: webCryptoRandom,
      host: 'serve',
      temporality: 'cumulative',
      tally,
      onBatchReady: () => ready++,
    });
    const record: ToolRecord = {
      tool: 'whoami',
      group: 'core',
      outcome: 'ok',
      errorCode: null,
      startedAt: 0,
      endedAt: 1,
      budgetUsed: 0,
      budgetLimit: 20,
      upstream: [],
    };
    for (let i = 0; i < MAX_QUEUED_SPANS + 50; i++) exporter.observer.toolCall(record);
    expect(tally.dropped).toBe(50);
    expect(ready).toBeGreaterThan(0);
    await exporter.flush();
    expect(c.exports).toHaveLength(MAX_QUEUED_SPANS / BATCH_ITEMS);
    expect(spansOf(c.exports)).toHaveLength(MAX_QUEUED_SPANS);
  });
});

describe('off', () => {
  it('records nothing: no recorder on the context', async () => {
    const s = await server(undefined);
    await s.call('search_orders', { limit: 1 });
    expect(s.contexts.at(-1)?.telemetry).toBeUndefined();
  });
});
