// SPDX-License-Identifier: Apache-2.0
// MCP Apps views on the team server (ADR-0033): the deployment switch and the capability of each request.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { harness, PUBLIC_URL } from './helpers.ts';

const APPS = {
  extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
};

async function seen(views: boolean, era: 'legacy' | 'modern', capabilities: object) {
  const h = await harness(views ? { config: { views: true } } : {});
  const client = await h.connect(await h.seed(), era, {}, { capabilities });
  const linked = (await client.listTools()).tools.filter((t) => t._meta?.['ui'] !== undefined);
  const uris = (await client.listResources()).resources.map((r) => r.uri).filter((u) => u.startsWith('ui:'));
  const read = await client.readResource({ uri: 'ui://mirakl-bridge/order-timeline' }).then(
    (r) => r.contents[0]?.mimeType,
    () => 'refused',
  );
  await client.close();
  return { linked: linked.map((t) => t.name).sort(), uris: uris.length, read };
}

const NOTHING = { linked: [], uris: 0, read: 'refused' };

describe('MCP Apps views over HTTP', () => {
  it('offers them to a 2026-era client that declares the extension, when switched on', async () => {
    expect(await seen(true, 'modern', APPS)).toEqual({
      linked: ['get_order', 'report_import_triage', 'report_shop_health'],
      uris: 3,
      read: 'text/html;profile=mcp-app',
    });
  });

  it.each([
    ['switched off', false, 'modern', APPS],
    ['a client without the extension', true, 'modern', {}],
    ['a 2025-era client, whose capabilities a stateless request does not carry', true, 'legacy', APPS],
  ] as const)('offers nothing: %s', async (_, views, era, capabilities) => {
    expect(await seen(views, era, capabilities)).toEqual(NOTHING);
  });
});

describe('the public catalogue with views switched on (ADR-0032, ADR-0033)', () => {
  it.each(['legacy', 'modern'] as const)('offers no view and no ui resource (%s)', async (era) => {
    const h = await harness({ config: { views: true, publicCatalogue: true } });
    const transport = new StreamableHTTPClientTransport(new URL(`${PUBLIC_URL}/catalogue/mcp`), {
      fetch: (input, init) =>
        Promise.resolve(h.app.request(input instanceof Request ? input : String(input), init)),
    });
    const client = new Client({ name: 'indexer', version: '0.0.0' }, {
      capabilities: APPS,
      ...(era === 'modern' ? { versionNegotiation: { mode: 'auto' } } : {}),
    } as ConstructorParameters<typeof Client>[1]);
    await client.connect(transport);
    const tools = await client.listTools();
    const resources = await client.listResources();
    expect(tools.tools.length).toBeGreaterThan(0);
    expect(JSON.stringify([tools, resources])).not.toMatch(/ui:\/\/|resourceUri|profile=mcp-app/);
    await expect(client.readResource({ uri: 'ui://mirakl-bridge/order-timeline' })).rejects.toThrow();
    await client.close();
  });
});
