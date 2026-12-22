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
import { describe, expect, it } from 'vitest';
import { harness, rpc } from './helpers.ts';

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
