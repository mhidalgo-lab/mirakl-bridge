// SPDX-License-Identifier: Apache-2.0
// Self-monitoring of the team server (ADR-0029): one scope per request, the export handed to waitUntil and never
// awaited, nothing about people, workspaces or tokens in it.
import {
  createOtlpExporter,
  type FetchLike,
  parseTelemetrySettings,
  type TelemetrySource,
  webCryptoRandom,
} from '@mirakl-bridge/core';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { TasksClientExtension } from '@modelcontextprotocol/client/ext/tasks';
import { describe, expect, it } from 'vitest';
import { FakeMirakl } from '../../core/test/harness/index.ts';
import { harness, PUBLIC_URL, rpc } from './helpers.ts';

function source(fetch: FetchLike): TelemetrySource {
  const settings = parseTelemetrySettings({
    MB_OTEL: 'true',
    MB_OTEL_ENDPOINT: 'https://collector.example.test',
  });
  if (settings === undefined) throw new Error('off');
  return {
    scope() {
      const exporter = createOtlpExporter({
        settings,
        fetch,
        clock: { now: () => Date.now() },
        random: webCryptoRandom,
        host: 'worker',
        temporality: 'delta',
      });
      return { observer: exporter.observer, done: () => exporter.flush() };
    },
  };
}

const call = (name: string, args: Record<string, unknown> = {}) =>
  rpc('tools/call', { name, arguments: args });

describe('team server telemetry', () => {
  it('sends a request’s records after the answer, without people, workspaces or tokens', async () => {
    const bodies: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = await harness({
      telemetry: source(async (_url, init) => {
        await gate;
        bodies.push(String(init.body));
        return new Response('{}');
      }),
    });
    const seeded = await h.seed({ slug: 'harbor-lane', email: 'dana@example.test' });
    const waited: Promise<unknown>[] = [];
    const executionCtx = {
      waitUntil: (p: Promise<unknown>) => void waited.push(p),
      passThroughOnException: () => undefined,
    };
    const res = await (
      h.app as unknown as { fetch(r: Request, env: unknown, ctx: unknown): Promise<Response> }
    ).fetch(
      new Request('https://mcp.example.test/w/harbor-lane/mcp', {
        method: 'POST',
        headers: {
          host: 'mcp.example.test',
          authorization: `Bearer ${seeded.token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(call('search_orders', { limit: 1 })),
      }),
      {},
      executionCtx,
    );
    // The answer is here while the collector has not answered yet.
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('order');
    expect(bodies).toEqual([]);
    release();
    await Promise.all(waited);
    expect(bodies).toHaveLength(2);
    const all = bodies.join('');
    expect(all).toContain('tools/call search_orders');
    for (const text of [
      seeded.token,
      seeded.userId,
      seeded.tokenId,
      seeded.grantId,
      seeded.workspace.id,
      'harbor',
      'dana',
      'example.test',
    ])
      expect(all, text).not.toContain(text);
  });

  it('answers the same when the collector fails, and sends nothing for a request without a tool call', async () => {
    let requests = 0;
    const h = await harness({
      telemetry: source(async () => {
        requests++;
        throw new Error('down');
      }),
    });
    const seeded = await h.seed();
    const listed = await h.mcp(`/w/${seeded.slug}/mcp`, seeded.token, rpc('tools/list'));
    expect(listed.status).toBe(200);
    await h.mcp(`/w/${seeded.slug}/mcp`, seeded.token, call('no_such_tool_SENTINEL'));
    expect(requests).toBe(0);
    const res = await h.mcp(`/w/${seeded.slug}/mcp`, seeded.token, call('search_orders', { limit: 1 }));
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain('"isError":true');
    expect(requests).toBeGreaterThan(0);
  });

  it('exports the record of a call that runs into the request time limit', async () => {
    const bodies: string[] = [];
    let hang = true;
    const h = await harness({
      telemetry: source(async (_url, init) => {
        bodies.push(String(init.body));
        return new Response('{}');
      }),
      config: { requestTimeoutMs: 100 },
      limits: { requestTimeoutMs: 30_000 },
      // Mirakl answers only by giving up when the call is aborted, a little later.
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          if (hang)
            init.signal?.addEventListener('abort', () => setTimeout(() => reject(new Error('aborted')), 50));
        }),
    });
    const seeded = await h.seed();
    const waited: Promise<unknown>[] = [];
    const executionCtx = {
      waitUntil: (p: Promise<unknown>) => void waited.push(p),
      passThroughOnException: () => undefined,
    };
    const res = await (
      h.app as unknown as { fetch(r: Request, env: unknown, ctx: unknown): Promise<Response> }
    ).fetch(
      new Request('https://mcp.example.test/w/harbor-lane/mcp', {
        method: 'POST',
        headers: {
          host: 'mcp.example.test',
          authorization: `Bearer ${seeded.token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(call('search_orders', { limit: 1 })),
      }),
      {},
      executionCtx,
    );
    hang = false;
    expect(res.status).toBe(504);
    // As the platform does: everything handed to waitUntil, also what is added while waiting.
    for (let i = 0; i < waited.length; i++) await waited[i];
    expect(bodies.join('')).toContain('tools/call search_orders');
  });
});

describe('a call that runs as a task (ADR-0030)', () => {
  it('is recorded once, when its work ends, with its outcome and requests and no marketplace text', async () => {
    const bodies: string[] = [];
    const settings = parseTelemetrySettings({
      MB_OTEL: 'true',
      MB_OTEL_ENDPOINT: 'https://collector.example.test',
    });
    if (settings === undefined) throw new Error('off');
    // One exporter for the process, as `serve` has: a task's record arrives after the request that started it.
    const exporter = createOtlpExporter({
      settings,
      fetch: async (_url, init) => {
        bodies.push(String(init.body));
        return new Response('{}');
      },
      clock: { now: () => Date.now() },
      random: webCryptoRandom,
      host: 'serve',
      temporality: 'delta',
    });
    const fake = new FakeMirakl({ poison: 'SENTINEL' });
    let requests = 0;
    let hang = false;
    let waiting = 0;
    const h = await harness({
      telemetry: { scope: () => ({ observer: exporter.observer, done: () => undefined }) },
      tasks: { heartbeatMs: 20 },
      fetch: (input, init) => {
        if (hang)
          return new Promise((_resolve, reject) => {
            waiting++;
            init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          });
        requests++;
        return fake.fetch(input, init);
      },
    });
    const seeded = await h.seed();
    const tasks = new TasksClientExtension();
    const client = new Client(
      { name: 'test', version: '0.0.0' },
      { versionNegotiation: { mode: 'auto' }, extensions: [tasks] },
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${PUBLIC_URL}/w/${seeded.slug}/mcp`), {
        fetch: (input, init) =>
          Promise.resolve(h.app.request(input instanceof Request ? input : String(input), init)),
        requestInit: { headers: { authorization: `Bearer ${seeded.token}` } },
      }),
    );
    const start = async (name = 'report_shop_health', args: Record<string, unknown> = {}) => {
      const outcome = await tasks.callTool({ name, arguments: args });
      if (outcome.kind !== 'task') throw new Error('expected a task');
      return outcome.task.taskId;
    };
    const exported = async () => {
      await exporter.flush();
      const spans = bodies
        .splice(0)
        .map((b) => JSON.parse(b))
        .flatMap((d) => d.resourceSpans?.[0].scopeSpans[0].spans ?? []);
      // biome-ignore lint/suspicious/noExplicitAny: OTLP/JSON
      return spans as any[];
    };
    const attributes = (span: { attributes: Array<{ key: string; value: Record<string, unknown> }> }) =>
      Object.fromEntries(span.attributes.map((a) => [a.key, Object.values(a.value)[0]]));

    await tasks.waitFor(await start(), { pollIntervalMs: 10 });
    const spans = await exported();
    const calls = spans.filter((s) => s.name === 'tools/call report_shop_health');
    expect(calls).toHaveLength(1);
    expect(attributes(calls[0])['mirakl_bridge.outcome']).toBe('ok');
    expect(requests).toBeGreaterThan(0);
    expect(spans.filter((s) => s.kind === 3)).toHaveLength(requests);
    expect(Number(attributes(calls[0])['mirakl_bridge.upstream.requests'])).toBe(requests);
    expect(JSON.stringify(spans)).not.toContain('SENTINEL');

    hang = true;
    // The export: a report turns a stopped section into a note and still answers, so its outcome stays `ok`.
    const cancelled = await start('list_offers', { updated_from: '2026-12-20T00:00:00Z' });
    for (let i = 0; i < 200 && waiting === 0; i++) await new Promise((r) => setTimeout(r, 10));
    await tasks.cancel(cancelled);
    // Waits for the work to stop.
    await h.deps.tasks?.close();
    const after = (await exported()).filter((s) => s.name === 'tools/call list_offers');
    expect(after).toHaveLength(1);
    expect(attributes(after[0])['mirakl_bridge.outcome']).toBe('error');
    await client.close();
  });
});
