// SPDX-License-Identifier: Apache-2.0
// MB_OUTPUT_SCHEMAS (ADR-0042): output schemas in tools/list, for clients that use them.
import { describe, expect, it } from 'vitest';
import { FakeMirakl } from './harness/index.ts';
import { connect } from './helpers.ts';
import { CALLS, NOW } from './hostile-fixtures.ts';

/** tools/list of the read tools with their output schemas, in bytes: a budget like the one without (catalogue.test.ts). */
const WITH_SCHEMAS_BUDGET_BYTES = 75_000;
const listed = async (outputSchemas: boolean) => {
  const { client } = await connect(new FakeMirakl(), undefined, { outputSchemas });
  return (await client.listTools()).tools;
};

describe('output schemas in tools/list', () => {
  it('sends an open object schema for every tool, and changes nothing else', async () => {
    const [off, on] = [await listed(false), await listed(true)];
    for (const tool of on) {
      expect(tool.outputSchema, tool.name).toMatchObject({ type: 'object' });
      expect(JSON.stringify(tool.outputSchema), tool.name).not.toMatch(/"additionalProperties":(false|\{\})/);
    }
    expect(on.map(({ outputSchema: _, ...rest }) => rest)).toEqual(off);
    expect(new TextEncoder().encode(JSON.stringify(on)).length).toBeLessThanOrEqual(
      WITH_SCHEMAS_BUDGET_BYTES,
    );
  });

  it('a client that checks results against the schemas accepts every one, cut results too', async () => {
    for (const limits of [undefined, { maxOutputRows: 1 }]) {
      const t = await connect(new FakeMirakl(), undefined, {
        now: NOW,
        outputSchemas: true,
        ...(limits === undefined ? {} : { limits }),
      });
      await t.client.listTools(); // the SDK client checks results only for the tools it has listed
      for (const [name, args] of CALLS) {
        const given = name === 'list_offers' && 'updated_from' in args;
        const r = await t.call(
          name,
          given ? { updated_from: new Date(NOW - 86_400_000).toISOString() } : args,
        );
        expect(r.isError, `${name}: ${r.text}`).toBe(false);
      }
    }
  });

  it('a refusal stays our own error, without structured content', async () => {
    const t = await connect(new FakeMirakl(), undefined, { outputSchemas: true });
    await t.client.listTools();
    const r = await t.call('get_order', { order_id: 'ORD-9999-Z' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('MB_NOT_FOUND');
  });
});
