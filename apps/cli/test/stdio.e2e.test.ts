// SPDX-License-Identifier: Apache-2.0
// End to end: the CLI as a child process, driven by the MCP client SDK over stdio, against the fake upstream behind
// a local HTTP server. Also checks that stdout carries only MCP frames and that the key never reaches stderr.
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
