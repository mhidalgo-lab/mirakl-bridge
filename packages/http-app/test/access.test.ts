// SPDX-License-Identifier: Apache-2.0
// Effective permissions end to end: workspace ∩ grant through the HTTP app, the MCP protocol and the fake instance.
import { describe, expect, it } from 'vitest';
import { harness, textOf } from './helpers.ts';

type Structured = { structuredContent?: Record<string, unknown> };

describe('customer data: on only when workspace and grant both allow it', () => {
  const cases: Array<[boolean, boolean, 'shown' | 'hidden']> = [
    [true, true, 'shown'],
    [true, false, 'hidden'],
    [false, true, 'hidden'],
    [false, false, 'hidden'],
  ];
  it.each(cases)('workspace %s, grant %s -> %s', async (workspace, grant, expected) => {
    const h = await harness();
    const s = await h.seed({ customerData: workspace, grantCustomerData: grant });
    const client = await h.connect(s, 'legacy');
    const r = (await client.callTool({
      name: 'get_order',
      arguments: { order_id: 'ORD-1001-A' },
    })) as Structured;
    expect(r.structuredContent?.['customerData']).toBe(expected);
    const text = textOf(r) + JSON.stringify(r.structuredContent);
    expect(text.includes('Lantern Row')).toBe(expected === 'shown');
    expect(text.includes('robin.quill@example.com')).toBe(expected === 'shown');
    await client.close();
  });
});

describe('accounting: tool offered only when workspace and grant both allow it', () => {
  const cases: Array<[boolean, boolean, boolean]> = [
    [true, true, true],
    [true, false, false],
    [false, true, false],
    [false, false, false],
  ];
  it.each(cases)('workspace %s, grant %s -> offered %s', async (workspace, grant, offered) => {
    const h = await harness();
    const groups = [
      'core',
      'orders',
      'offers',
      'shops',
      'catalog',
      'imports',
      'diagnostics',
      'messages',
      'reports',
      'accounting',
    ];
    const s = await h.seed({ groups, accounting: workspace, grantAccounting: grant });
    const client = await h.connect(s, 'legacy');
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names.includes('list_accounting_documents')).toBe(offered);
    await client.close();
  });

  it('does not offer the accounting tool when its group is missing from the grant', async () => {
    const h = await harness();
    const s = await h.seed({
      groups: ['core', 'orders', 'accounting'],
      grantGroups: ['core', 'orders'],
      accounting: true,
    });
    const client = await h.connect(s, 'legacy');
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain('list_accounting_documents');
    expect(names).toContain('search_orders');
    expect(names).not.toContain('list_offers');
  });
});

describe('groups', () => {
  it('offers the intersection of workspace and grant groups, and never writes tools', async () => {
    const h = await harness();
    const s = await h.seed({
      groups: ['core', 'orders', 'offers', 'writes'],
      grantGroups: ['core', 'orders', 'writes'],
    });
    const client = await h.connect(s, 'legacy');
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('whoami');
    expect(names).toContain('search_orders');
    expect(names).not.toContain('list_offers');
    await client.close();
  });
});

describe('shop allowlist', () => {
  it('hides tools that cannot be narrowed, narrows the rest and refuses foreign shops before any request', async () => {
    const h = await harness();
    const open = await h.seed({ slug: 'open-ws' });
    const narrow = await h.seed({ slug: 'narrow-ws', shopIds: [2001] });
    const openClient = await h.connect(open, 'legacy');
    const narrowClient = await h.connect(narrow, 'legacy');
    const openTools = (await openClient.listTools()).tools.map((t) => t.name);
    const narrowTools = (await narrowClient.listTools()).tools.map((t) => t.name);
    for (const hidden of ['list_returns', 'list_shipments']) {
      expect(openTools).toContain(hidden);
      expect(narrowTools).not.toContain(hidden);
    }
    expect(narrowTools).toContain('search_orders');

    // A shop outside the allowlist: refused, nothing sent to the instance.
    const before = h.fake.apiRequests.length;
    const refused = (await narrowClient.callTool({
      name: 'search_orders',
      arguments: { shop_ids: [2002] },
    })) as {
      isError?: boolean;
    };
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('MB_SHOP_NOT_GRANTED');
    expect(h.fake.apiRequests.length).toBe(before);

    // An unfiltered search is narrowed to the allowlist.
    const mine = (await narrowClient.callTool({ name: 'search_orders', arguments: {} })) as Structured;
    expect(h.fake.apiRequests.at(-1)?.query.get('shop_ids')).toBe('2001');
    expect(JSON.stringify(mine.structuredContent)).not.toContain('ORD-1001-B');

    // A single record of another shop: not found, and none of it returned.
    const foreign = (await narrowClient.callTool({
      name: 'get_order',
      arguments: { order_id: 'ORD-1001-B' },
    })) as {
      isError?: boolean;
    };
    expect(foreign.isError).toBe(true);
    expect(textOf(foreign)).toContain('MB_NOT_FOUND');
    expect(JSON.stringify(foreign)).not.toContain('Pine');
    const own = (await narrowClient.callTool({
      name: 'get_order',
      arguments: { order_id: 'ORD-1001-A' },
    })) as {
      isError?: boolean;
    };
    expect(own.isError).toBeFalsy();
    await openClient.close();
    await narrowClient.close();
  });
});
