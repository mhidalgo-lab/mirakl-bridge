// SPDX-License-Identifier: Apache-2.0
// MB_OUTPUT_SCHEMAS on the team server (ADR-0042): one switch for the deployment; the public catalogue never has them.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { harness, PUBLIC_URL } from './helpers.ts';

describe('output schemas over HTTP', () => {
  it.each(['legacy', 'modern'] as const)('sends them only when switched on (%s)', async (era) => {
    for (const on of [false, true]) {
      const h = await harness(on ? { config: { outputSchemas: true } } : {});
      const client = await h.connect(await h.seed(), era);
      const { tools } = await client.listTools();
      expect(tools.length).toBeGreaterThan(0);
      expect(tools.every((t) => (t.outputSchema !== undefined) === on)).toBe(true);
      await client.close();
    }
  });

  it('the public catalogue never carries them (ADR-0032)', async () => {
    const h = await harness({ config: { outputSchemas: true, publicCatalogue: true } });
    const client = new Client({ name: 'indexer', version: '0.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${PUBLIC_URL}/catalogue/mcp`), {
        fetch: (input, init) =>
          Promise.resolve(h.app.request(input instanceof Request ? input : String(input), init)),
      }),
    );
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.filter((t) => t.outputSchema !== undefined)).toEqual([]);
    await client.close();
  });
});
