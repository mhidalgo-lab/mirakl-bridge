// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { harness, textOf } from './helpers.ts';

describe.each(['legacy', 'modern'] as const)('MCP over HTTP, %s era', (era) => {
  it('lists tools, answers whoami and searches orders (operator)', async () => {
    const h = await harness();
    const s = await h.seed({ slug: 'harbor-lane' });
    const client = await h.connect(s, era);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toContain('whoami');
    expect(tools).toContain('search_orders');
    expect(tools).toContain('list_shops');
    expect(tools).not.toContain('list_accounting_documents');

    const who = textOf(await client.callTool({ name: 'whoami', arguments: {} }));
    expect(who).toContain('harbor-lane');
    expect(who).toContain('operator');

    const orders = (await client.callTool({ name: 'search_orders', arguments: {} })) as {
      isError?: boolean;
    };
    expect(orders.isError).toBeFalsy();
    expect(textOf(orders)).toMatch(/order\(s\) on connection "harbor-lane" \(operator\)/);
    await client.close();
  });

  it('serves a seller workspace without operator-only tools', async () => {
    const h = await harness();
    const s = await h.seed({ slug: 'pine-shop', role: 'seller' });
    const client = await h.connect(s, era);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).not.toContain('list_shops');
    expect(tools).toContain('search_orders');
    expect(textOf(await client.callTool({ name: 'search_orders', arguments: {} }))).toContain('(seller)');
    await client.close();
  });
});

describe('stateless serving', () => {
  it('answers GET and DELETE as the SDK stateless mode does, after authentication', async () => {
    const h = await harness();
    const s = await h.seed();
    for (const method of ['GET', 'DELETE']) {
      const res = await h.request(`/w/${s.slug}/mcp`, {
        method,
        headers: { authorization: `Bearer ${s.token}`, accept: 'application/json, text/event-stream' },
      });
      expect(res.status).toBe(405);
    }
    const noAuth = await h.request(`/w/${s.slug}/mcp`, { method: 'GET' });
    expect(noAuth.status).toBe(401);
  });

  it('builds a fresh server for every request: two workspaces never mix', async () => {
    const h = await harness();
    const a = await h.seed({ slug: 'harbor-lane', role: 'operator' });
    const b = await h.seed({ slug: 'pine-shop', role: 'seller' });
    const [ca, cb] = await Promise.all([h.connect(a, 'legacy'), h.connect(b, 'legacy')]);
    const [ra, rb] = await Promise.all([
      ca.callTool({ name: 'whoami', arguments: { probe: false } }),
      cb.callTool({ name: 'whoami', arguments: { probe: false } }),
    ]);
    expect(textOf(ra)).toContain('harbor-lane');
    expect(textOf(rb)).toContain('pine-shop');
    expect(textOf(ra)).not.toContain('pine-shop');
  });
});

describe('call budget and OAuth', () => {
  it('keeps one request of the budget for the token exchange: tools that would not fit are not offered', async () => {
    const h = await harness({
      limits: { callBudget: 5 },
      config: { budgetReason: 'the Free plan preset allows 5 upstream requests per call' },
    });
    const bearer = await h.seed({ slug: 'harbor-lane', authKind: 'bearer' });
    const oauth = await h.seed({ slug: 'harbor-oauth', authKind: 'oauth2' });
    const names = async (s: typeof bearer) => {
      const c = await h.connect(s, 'modern');
      const out = (await c.listTools()).tools.map((t) => t.name);
      return { out, c };
    };
    const b = await names(bearer);
    expect(b.out).toContain('get_order'); // cost 5 fits a budget of 5
    const o = await names(oauth);
    expect(o.out).not.toContain('get_order');
    expect(o.out).toContain('search_orders'); // cost 3
    const who = textOf(await o.c.callTool({ name: 'whoami', arguments: { probe: false } }));
    expect(who).toContain('get_order');
    expect(who).toContain('kept for the OAuth token exchange');
    expect(who).toContain('the Free plan preset allows 5 upstream requests per call');
    await b.c.close();
    await o.c.close();
  });
});

describe('back-office links (ADR-0026)', () => {
  it('uses the templates of the workspace role', async () => {
    const h = await harness({
      config: {
        backofficeLinks: {
          operator: { order: '/operator/{order_id}' },
          seller: { order: '/seller/{order_id}' },
        },
      },
    });
    for (const role of ['operator', 'seller'] as const) {
      const s = await h.seed({ slug: `harbor-${role}`, role });
      const client = await h.connect(s, 'modern');
      const out = textOf(await client.callTool({ name: 'get_order', arguments: { order_id: 'ORD-1001-A' } }));
      expect(out).toContain(`https://harbor-lane.mirakl.net/${role}/ORD-1001-A`);
      await client.close();
    }
  });
});
