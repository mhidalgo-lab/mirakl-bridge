// SPDX-License-Identifier: Apache-2.0
// Read-only checks against a real Mirakl test instance. Assertions are about shape, never about a marketplace's data,
// and nothing the instance returns is printed. Skipped without MB_LIVE_URL and a MB_LIVE_* credential.
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildMcpServer, CORE_TOOLS } from '../packages/core/src/index.ts';
import { testContext } from '../packages/core/test/harness/index.ts';
import { liveSettings } from './env.ts';
import { readonlyFetch } from './readonly-fetch.ts';

const settings = liveSettings();

describe.skipIf(settings === undefined)('live marketplace', () => {
  let client: Client;
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: Array<{ text?: string }>;
      structuredContent?: Record<string, unknown>;
    };
    return {
      isError: r.isError === true,
      text: r.content.map((c) => c.text ?? '').join('\n'),
      structured: r.structuredContent,
    };
  };

  beforeAll(async () => {
    if (!settings) return;
    const auth = settings.connection.auth;
    const fetch = readonlyFetch(
      settings.connection.apiBase,
      auth.kind === 'oauth2' ? auth.tokenUrl : undefined,
    );
    const server = buildMcpServer({
      tools: CORE_TOOLS.filter((t) => t.roles.includes(settings.connection.role)),
      contextFor: () => testContext({ fetch, connections: [settings.connection] }),
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    client = new Client({ name: 'live', version: '0.0.0' });
    await client.connect(a);
  });

  it('whoami checks the connection', async () => {
    const r = await call('whoami');
    expect(r.isError).toBe(false);
    expect(r.structured?.['check']).toMatchObject({ status: 'ok' });
  });

  it('search_orders returns rows of the documented shape', async () => {
    const r = await call('search_orders', { limit: 5 });
    expect(r.isError).toBe(false);
    for (const o of (r.structured?.['items'] ?? []) as Array<Record<string, unknown>>) {
      expect(typeof o['order_id']).toBe('string');
      expect(typeof o['state']).toBe('string');
    }
  });

  it('get_order and diagnose_order read one order', async () => {
    const orderId = settings?.knownOrderId;
    if (orderId === undefined) return;
    expect((await call('get_order', { order_id: orderId })).isError).toBe(false);
    const d = await call('diagnose_order', { order_id: orderId });
    expect(d.isError).toBe(false);
    expect(Array.isArray(d.structured?.['checks'])).toBe(true);
  });

  it('reference data and the catalog model read', async () => {
    for (const [name, args] of [
      ['list_reference_data', { kind: 'reasons' }],
      ['list_hierarchies', { max_level: 1 }],
    ] as const) {
      const r = await call(name, args);
      expect(r.isError, name).toBe(false);
    }
  });
});
