// SPDX-License-Identifier: Apache-2.0
// MCP Apps views on the team server (ADR-0033): the deployment switch and the capability of each request.
import { describe, expect, it } from 'vitest';
import { harness } from './helpers.ts';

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
