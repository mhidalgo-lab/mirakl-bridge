// SPDX-License-Identifier: Apache-2.0
// End to end: the CLI as a child process, driven by the MCP client SDK over stdio, against the fake upstream behind
// a local HTTP server. Also checks that stdout carries only MCP frames and that the key never reaches stderr.
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FAKE_SELLER_KEY, FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { type FakeHttpServer, serveFake } from './fake-server.ts';

const ENTRY = fileURLToPath(new URL('../src/index.ts', import.meta.url));
const fake = new FakeMirakl();
let server: FakeHttpServer;
let endpoint = '';

beforeAll(async () => {
  server = await serveFake(fake);
  endpoint = server.endpoint;
});

afterAll(() => server.close());

describe('stdio', () => {
  it('serves the seller catalogue and answers an order search', async () => {
    let stderr = '';
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--conditions=source', ENTRY],
      env: {
        PATH: process.env['PATH'] ?? '',
        MB_URL: 'https://harbor-lane.mirakl.net',
        MB_API_KEY: FAKE_SELLER_KEY,
        MB_TEST_ENDPOINT: endpoint,
      },
      stderr: 'pipe',
    });
    transport.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    const client = new Client({ name: 'e2e', version: '0.0.0' });
    await client.connect(transport);
    const tools = await client.listTools();
    // A seller credential: operator-only tools are not offered.
    expect(tools.tools.map((t) => t.name)).not.toContain('list_shops');
    expect(tools.tools.map((t) => t.name)).toContain('search_orders');
    const r = (await client.callTool({ name: 'search_orders', arguments: {} })) as {
      content: Array<{ text: string }>;
    };
    expect(r.content[0]?.text).toMatch(/^3 of 3 order\(s\) on connection "default" \(seller\)/);
    await client.close();
    expect(stderr).toContain('MB_TEST_ENDPOINT is set');
    expect(stderr).not.toContain(FAKE_SELLER_KEY);
  });

  it('with only MB_URL set serves the setup tool, which says what is missing (ADR-0034)', async () => {
    let stderr = '';
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--conditions=source', ENTRY],
      env: { PATH: process.env['PATH'] ?? '', MB_URL: 'https://harbor-lane.mirakl.net' },
      stderr: 'pipe',
    });
    transport.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    const client = new Client({ name: 'e2e', version: '0.0.0' });
    await client.connect(transport);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['whoami']);
    const r = (await client.callTool({ name: 'whoami', arguments: {} })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toContain('MB_API_KEY');
    await client.close();
    expect(stderr).toContain('not configured');
  });

  it.each([
    ['true', ['get_order']],
    ['false', []],
  ])('with MB_VIEWS=%s links views for a client that declares MCP Apps (ADR-0033)', async (views, linked) => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--conditions=source', ENTRY],
      env: {
        PATH: process.env['PATH'] ?? '',
        MB_URL: 'https://harbor-lane.mirakl.net',
        MB_API_KEY: FAKE_SELLER_KEY,
        MB_TEST_ENDPOINT: endpoint,
        MB_TOOLS: 'get_order',
        MB_VIEWS: views,
      },
      stderr: 'pipe',
    });
    const client = new Client(
      { name: 'e2e', version: '0.0.0' },
      {
        capabilities: {
          extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
        },
      },
    );
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.filter((t) => t._meta?.['ui'] !== undefined).map((t) => t.name)).toEqual(linked);
    await client.close();
  });

  describe('writes (ADR-0024)', () => {
    // A fresh fake per test: a confirmed shipment changes the order.
    let fake: FakeMirakl;
    let server: FakeHttpServer;
    beforeEach(async () => {
      fake = new FakeMirakl();
      server = await serveFake(fake);
    });
    afterEach(() => server.close());
    const connect = async (
      extra: Record<string, string>,
      elicitation: false | { accept: boolean },
    ): Promise<{ client: Client; asked: string[]; stderr: () => string }> => {
      let stderr = '';
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: ['--conditions=source', ENTRY],
        env: {
          PATH: process.env['PATH'] ?? '',
          MB_URL: 'https://harbor-lane.mirakl.net',
          MB_API_KEY: FAKE_SELLER_KEY,
          MB_TEST_ENDPOINT: server.endpoint,
          ...extra,
        },
        stderr: 'pipe',
      });
      transport.stderr?.on('data', (d: Buffer) => {
        stderr += d.toString();
      });
      const asked: string[] = [];
      const client = new Client(
        { name: 'e2e', version: '0.0.0' },
        { capabilities: elicitation === false ? {} : { elicitation: { form: {} } } },
      );
      if (elicitation !== false) {
        client.setRequestHandler('elicitation/create', async (request) => {
          asked.push(String((request.params as { message?: unknown }).message));
          return { action: 'accept', content: { approve: elicitation.accept } } as never;
        });
      }
      await client.connect(transport);
      return { client, asked, stderr: () => stderr };
    };
    const ON = { MB_WRITES: 'true', MB_WRITES_EXPERIMENTAL: 'true' };

    it('lists no write tool by default', async () => {
      const { client } = await connect({}, { accept: true });
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names).not.toContain('confirm_order_shipment');
      await client.close();
    });

    it('sends a write once a person approves in the client, and says so in whoami', async () => {
      const before = fake.writes.length;
      const { client, asked, stderr } = await connect(ON, { accept: true });
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names).toContain('confirm_order_shipment');
      const who = (await client.callTool({ name: 'whoami', arguments: { probe: false } })) as {
        content: Array<{ text: string }>;
        structuredContent?: { writes?: { approval?: string; remainingToday?: number } };
      };
      expect(who.content[0]?.text).toContain('experimental and unverified');
      expect(who.structuredContent?.writes).toMatchObject({ approval: 'client', remainingToday: 20 });
      const r = (await client.callTool({
        name: 'confirm_order_shipment',
        arguments: { order_id: 'ORD-1002-A' },
      })) as { isError?: boolean; structuredContent?: { status?: string } };
      expect(r.isError).not.toBe(true);
      expect(r.structuredContent?.status).toBe('done');
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain('Confirm that order ORD-1002-A has shipped');
      expect(fake.writes.length).toBe(before + 1);
      await client.close();
      expect(stderr()).toContain('write.outcome');
      expect(stderr()).not.toContain(FAKE_SELLER_KEY);
    });

    it('sends nothing when the person declines', async () => {
      const before = fake.writes.length;
      const { client } = await connect(ON, { accept: false });
      const r = (await client.callTool({
        name: 'confirm_order_shipment',
        arguments: { order_id: 'ORD-1002-A' },
      })) as { structuredContent?: { status?: string } };
      expect(r.structuredContent?.status).toBe('declined');
      expect(fake.writes.length).toBe(before);
      await client.close();
    });

    it('refuses with MB_APPROVAL_UNAVAILABLE for a client that cannot ask', async () => {
      const before = fake.writes.length;
      const { client } = await connect(ON, false);
      const who = (await client.callTool({ name: 'whoami', arguments: { probe: false } })) as {
        content: Array<{ text: string }>;
      };
      expect(who.content[0]?.text).toContain('write tools will refuse');
      const r = (await client.callTool({
        name: 'confirm_order_shipment',
        arguments: { order_id: 'ORD-1002-A' },
      })) as { isError?: boolean; content: Array<{ text: string }> };
      expect(r.isError).toBe(true);
      expect(r.content[0]?.text).toMatch(/^MB_APPROVAL_UNAVAILABLE/);
      expect(fake.writes.length).toBe(before);
      await client.close();
    });
  });

  it('serves only the setup tool when unconfigured', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--conditions=source', ENTRY],
      env: { PATH: process.env['PATH'] ?? '' },
      stderr: 'ignore',
    });
    const client = new Client({ name: 'e2e', version: '0.0.0' });
    await client.connect(transport);
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual(['whoami']);
    const r = (await client.callTool({ name: 'whoami', arguments: {} })) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toMatch(/^MB_CONFIG_MISSING/);
    await client.close();
  });
});
