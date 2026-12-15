// SPDX-License-Identifier: Apache-2.0
// The observer event of a tool call (audit, P2-08): argument names, never values.
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { buildMcpServer, CORE_TOOLS, type ToolCallEvent } from '../src/index.ts';
import { FakeMirakl, testContext } from './harness/index.ts';

describe('ToolCallEvent', () => {
  it('lists the sorted names of the arguments given, never a value, and "(unknown)" for undeclared names', async () => {
    const events: ToolCallEvent[] = [];
    const fake = new FakeMirakl();
    const server = buildMcpServer({
      tools: CORE_TOOLS,
      contextFor: () => testContext({ fetch: fake.fetch }),
      onToolCall: (e) => events.push(e),
    });
    const [c, s] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    const client = new Client({ name: 't', version: '0' });
    await client.connect(c);
    await client.callTool({
      name: 'search_orders',
      arguments: { shop_name: 'SENTINEL-VALUE', limit: 3, mystery: 'SENTINEL-VALUE' },
    });
    await client.callTool({ name: 'whoami', arguments: { probe: false } });
    expect(events.map((e) => e.argNames)).toEqual([['(unknown)', 'limit', 'shop_name'], ['probe']]);
    expect(JSON.stringify(events)).not.toContain('SENTINEL');
    expect(events[0]?.requestId).toMatch(/^[0-9a-f]{16}$/);
  });
});
