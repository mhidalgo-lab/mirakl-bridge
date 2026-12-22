// SPDX-License-Identifier: Apache-2.0
// Self-monitoring of the published CLI (ADR-0029): stdio and `serve` against a collector on loopback.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@mirakl-bridge/core';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FAKE_SELLER_KEY, FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { ConfigError, loadConfig } from '../src/config.ts';
import { parseServeEnv } from '../src/serve/env.ts';
import { startServe } from '../src/serve/index.ts';
import { cli, freePort, scratch, seed } from './cli-helpers.ts';
import { type FakeHttpServer, serveFake } from './fake-server.ts';

const ENTRY = fileURLToPath(new URL('../src/index.ts', import.meta.url));
let upstream: FakeHttpServer;
let collectorUrl = '';
const received: Array<{ path: string; key: string | undefined; body: string }> = [];
const collector = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  received.push({
    path: req.url ?? '',
    key: req.headers['x-api-key'] as string | undefined,
    body: Buffer.concat(chunks).toString('utf8'),
  });
  res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
});

beforeAll(async () => {
  upstream = await serveFake(new FakeMirakl());
  await new Promise<void>((resolve) => collector.listen(0, '127.0.0.1', resolve));
  collectorUrl = `http://127.0.0.1:${(collector.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await upstream.close();
  collector.closeAllConnections();
  await new Promise<void>((resolve) => collector.close(() => resolve()));
});
beforeEach(() => {
  received.length = 0;
});

async function stdioSearch(extra: Record<string, string>): Promise<{ text: string; stderr: string }> {
  let stderr = '';
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--conditions=source', ENTRY],
    env: {
      PATH: process.env['PATH'] ?? '',
      MB_URL: 'https://harbor-lane.mirakl.net',
      MB_API_KEY: FAKE_SELLER_KEY,
      MB_TEST_ENDPOINT: upstream.endpoint,
      ...extra,
    },
    stderr: 'pipe',
  });
  transport.stderr?.on('data', (d: Buffer) => {
    stderr += d.toString();
  });
  const client = new Client({ name: 'e2e', version: '0.0.0' });
  // A line on stdout that is not an MCP frame surfaces as a transport error.
  const errors: unknown[] = [];
  client.onerror = (e) => errors.push(e);
  await client.connect(transport);
  const r = (await client.callTool({ name: 'search_orders', arguments: {} })) as {
    content: Array<{ text: string }>;
  };
  await client.close();
  expect(errors).toEqual([]);
  return { text: r.content[0]?.text ?? '', stderr };
}

describe('telemetry settings of the CLI', () => {
  const base = { MB_URL: 'https://harbor-lane.mirakl.net', MB_API_KEY: FAKE_SELLER_KEY };
  it('are known to stdio and serve, and refused with a ConfigError', () => {
    const on = { MB_OTEL: 'true', MB_OTEL_ENDPOINT: 'https://collector.example.test' };
    expect(loadConfig({ ...base, ...on })).toHaveProperty('telemetry.endpoint', on.MB_OTEL_ENDPOINT);
    expect(loadConfig(base)).not.toHaveProperty('telemetry');
    expect(() => loadConfig({ ...base, MB_OTEL: 'true' })).toThrow(ConfigError);
    const serve = { MB_DATABASE: '/tmp/x.db', MB_PUBLIC_URL: 'https://mcp.example.test' };
    expect(parseServeEnv({ ...serve, ...on }, { mode: 'serve' })).toHaveProperty('telemetry.signals');
    expect(parseServeEnv(serve, { mode: 'serve' })).not.toHaveProperty('telemetry');
    expect(() => parseServeEnv({ ...serve, MB_OTEL: 'true' }, { mode: 'serve' })).toThrow(ConfigError);
    // Local admin commands accept the settings of the server and export nothing.
    expect(parseServeEnv({ ...serve, ...on }, { mode: 'admin' })).not.toHaveProperty('telemetry');
  });
});

describe('stdio telemetry', () => {
  it('is off without MB_OTEL, whatever other OTEL_* and MB_OTEL_* say', async () => {
    const r = await stdioSearch({
      MB_OTEL_ENDPOINT: collectorUrl,
      OTEL_EXPORTER_OTLP_ENDPOINT: collectorUrl,
      OTEL_EXPORTER_OTLP_HEADERS: 'x-api-key=ambient',
    });
    expect(r.text).toMatch(/^3 of 3 order/);
    expect(received).toEqual([]);
  });

  it('exports what is waiting when the client leaves, with the header and without secrets in logs', async () => {
    const r = await stdioSearch({
      MB_OTEL: 'true',
      MB_OTEL_ENDPOINT: collectorUrl,
      MB_OTEL_HEADERS: 'x-api-key=otlp-SECRET',
      MB_OTEL_INTERVAL_MS: '300000',
    });
    expect(r.text).toMatch(/^3 of 3 order/);
    // One export of metrics at start (the dropped count at zero) and the last one on the way out.
    expect(received.map((x) => x.path).sort()).toEqual(['/v1/metrics', '/v1/metrics', '/v1/traces']);
    expect(received[0]?.body).toContain('mirakl_bridge.telemetry.dropped');
    expect(received.every((x) => x.key === 'otlp-SECRET')).toBe(true);
    expect(received.map((x) => x.body).join('')).not.toContain(FAKE_SELLER_KEY);
    expect(r.stderr).not.toContain('otlp-SECRET');
  });

  it('answers the same with a collector that is not there', async () => {
    const r = await stdioSearch({
      MB_OTEL: 'true',
      MB_OTEL_ENDPOINT: `http://127.0.0.1:${await freePort()}`,
      MB_OTEL_INTERVAL_MS: '1000',
    });
    expect(r.text).toMatch(/^3 of 3 order/);
  });
});

describe('serve telemetry', () => {
  it('exports the calls of the team server, the last ones when it closes', async () => {
    const s = scratch(upstream.endpoint);
    try {
      await seed(s.env);
      const slug = 'harbor';
      const issued = await cli(
        [
          'admin',
          'token',
          'create',
          '--user',
          'grace@harbor-lane.example',
          '--workspace',
          slug,
          '--name',
          'laptop',
          '--json',
        ],
        s.env,
      );
      expect(issued.err).toBe('');
      const token = issued.json().token as string;
      const port = await freePort();
      const handle = await startServe(
        {
          ...s.env,
          MB_PUBLIC_URL: `http://127.0.0.1:${port}`,
          MB_LISTEN: `127.0.0.1:${port}`,
          MB_OTEL: 'true',
          MB_OTEL_ENDPOINT: collectorUrl,
          MB_OTEL_INTERVAL_MS: '300000',
        },
        { logger: createLogger({ level: 'error', sink: () => undefined }) },
      );
      const res = await fetch(`http://127.0.0.1:${port}/w/${slug}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'search_orders', arguments: { limit: 1 } },
        }),
      });
      expect(res.status).toBe(200);
      await res.text();
      expect(received.map((x) => x.path)).not.toContain('/v1/traces');
      await handle.close();
      const traces = received.find((x) => x.path === '/v1/traces')?.body ?? '';
      expect(traces).toContain('tools/call search_orders');
      expect(traces).toContain('"stringValue":"serve"');
      for (const text of [token, slug, 'example.test', 'harbor'])
        expect(received.map((x) => x.body).join('')).not.toContain(text);
    } finally {
      s.cleanup();
    }
  });
});
