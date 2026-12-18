// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { purgeAudit } from '../src/index.ts';
import { FIXED_NOW, harness, textOf } from './helpers.ts';

const SENTINEL = 'ZZ-SENTINEL-VALUE-4417';

describe('tool-call audit', () => {
  it('records names, ids and numbers only: an argument value never reaches a column or a log line', async () => {
    const h = await harness();
    const s = await h.seed();
    const client = await h.connect(s, 'legacy');
    await client.callTool({
      name: 'search_orders',
      arguments: { shop_name: SENTINEL, limit: 5, states: ['SHIPPED'], not_a_declared_argument: SENTINEL },
    });
    await client.callTool({ name: 'get_order', arguments: { order_id: `ORD-${SENTINEL}` } });
    const rows = (await h.storage.audit.list()).items;
    const tools = rows.filter((r) => r.kind === 'tool');
    expect(tools.map((r) => r.action).sort()).toEqual(['get_order', 'search_orders']);
    const search = tools.find((r) => r.action === 'search_orders');
    expect(search).toMatchObject({
      outcome: expect.stringMatching(/ok|error/),
      userId: s.userId,
      tokenId: s.tokenId,
      workspaceId: s.workspace.id,
      argNames: ['(unknown)', 'limit', 'shop_name', 'states'],
    });
    expect(search?.requestId).toMatch(/^[0-9a-f]{16}$/);
    expect(search?.durationMs).toBeGreaterThanOrEqual(0);
    expect(search?.passThrough).toBeUndefined();
    expect(tools.find((r) => r.action === 'get_order')?.argNames).toEqual(['order_id']);
    expect(JSON.stringify(rows)).not.toContain(SENTINEL);
    expect(JSON.stringify(rows)).not.toContain('not_a_declared_argument');
    expect(h.logs.join('\n')).not.toContain(SENTINEL);
    await client.close();
  });

  it('records outcome ok, error with its code, and refused for our own limits and grants', async () => {
    const h = await harness();
    const s = await h.seed({ shopIds: [2001] });
    const client = await h.connect(s, 'legacy');
    await client.callTool({ name: 'whoami', arguments: { probe: false } });
    await client.callTool({ name: 'get_order', arguments: { order_id: 'ORD-NOPE-A' } });
    await client.callTool({ name: 'search_orders', arguments: { shop_ids: [2002] } });
    const byAction = Object.fromEntries((await h.storage.audit.list()).items.map((r) => [r.action, r]));
    expect(byAction['whoami']).toMatchObject({ outcome: 'ok', upstreamRequests: 0 });
    expect(byAction['get_order']).toMatchObject({ outcome: 'error', errorCode: 'MB_NOT_FOUND' });
    expect(byAction['search_orders']).toMatchObject({ outcome: 'refused', errorCode: 'MB_SHOP_NOT_GRANTED' });
    expect(byAction['get_order']?.upstreamRequests).toBeGreaterThanOrEqual(1);
  });

  it('never changes a tool result when the audit write fails, and logs the failure', async () => {
    const h = await harness();
    const s = await h.seed();
    const client = await h.connect(s, 'legacy');
    const audit = h.storage.audit as { append: unknown };
    audit.append = async () => {
      throw new Error(`disk gone ${SENTINEL}`);
    };
    const r = await client.callTool({ name: 'whoami', arguments: { probe: false } });
    expect(textOf(r)).toContain('harbor-lane');
    expect(h.logs.join('\n')).toContain('audit write failed');
  });
});

describe('prompt and completion audit', () => {
  it('records prompts/get and completion/complete by prompt and argument name, never a value', async () => {
    const h = await harness();
    const s = await h.seed();
    const client = await h.connect(s, 'legacy');
    await client.getPrompt({ name: 'investigate-order', arguments: { order: `ORD-${SENTINEL}` } });
    await client.complete({
      ref: { type: 'ref/prompt', name: 'shop-review' },
      argument: { name: 'connection', value: SENTINEL },
    });
    const rows = (await h.storage.audit.list()).items.filter((r) => r.kind === 'tool');
    const get = rows.find((r) => r.action === 'prompts.get.investigate-order');
    expect(get).toMatchObject({
      outcome: 'ok',
      userId: s.userId,
      tokenId: s.tokenId,
      workspaceId: s.workspace.id,
      argNames: ['order'],
      upstreamRequests: 0,
    });
    expect(get?.requestId).toMatch(/^[0-9a-f]{16}$/);
    expect(rows.find((r) => r.action === 'completion.complete.shop-review')).toMatchObject({
      outcome: 'ok',
      argNames: ['connection'],
    });
    expect(JSON.stringify(rows)).not.toContain(SENTINEL);
    await client.close();
  });

  it('records a prompt the caller is not offered as refused, with a well-formed name only', async () => {
    const h = await harness();
    const s = await h.seed();
    const client = await h.connect(s, 'legacy');
    await expect(client.getPrompt({ name: `no such prompt ${SENTINEL}` })).rejects.toThrow();
    await expect(client.getPrompt({ name: 'not-a-prompt' })).rejects.toThrow();
    const rows = (await h.storage.audit.list()).items.filter((r) => r.action.startsWith('prompts.get.'));
    expect(rows.map((r) => r.action).sort()).toEqual(['prompts.get.(unknown)', 'prompts.get.not-a-prompt']);
    for (const r of rows) expect(r).toMatchObject({ outcome: 'refused', errorCode: 'MB_TOOL_DISABLED' });
    expect(JSON.stringify(rows)).not.toContain(SENTINEL);
    await client.close();
  });
});

describe('purgeAudit', () => {
  it('deletes rows past retention in batches and keeps the rest', async () => {
    const h = await harness();
    const day = 86_400_000;
    for (let i = 0; i < 7; i++)
      await h.storage.audit.append({
        at: FIXED_NOW - 100 * day + i,
        kind: 'tool',
        action: 'old',
        outcome: 'ok',
      });
    for (let i = 0; i < 3; i++)
      await h.storage.audit.append({
        at: FIXED_NOW - 10 * day + i,
        kind: 'tool',
        action: 'recent',
        outcome: 'ok',
      });
    const calls: number[] = [];
    const real = h.storage.audit.purge.bind(h.storage.audit);
    const counting = {
      limits: h.storage.limits,
      audit: {
        purge: async (b: number, m: number) => {
          calls.push(m);
          return real(b, m);
        },
      },
    };
    expect(await purgeAudit(counting as never, 90, FIXED_NOW, 3)).toBe(7);
    expect(calls.length).toBe(3);
    const left = (await h.storage.audit.list()).items;
    expect(left.map((r) => r.action)).toEqual(['recent', 'recent', 'recent']);
    expect(await purgeAudit(h.storage, 90, FIXED_NOW)).toBe(0);
  });

  it('also deletes sessions past their expiry or idle for longer than the idle limit, and keeps live ones', async () => {
    const h = await harness();
    const person = await h.storage.users.create(
      { name: 'Ada', email: 'ada@example.com', role: 'owner' },
      FIXED_NOW,
    );
    const identity = await h.storage.identities.bind(
      { userId: person.id, provider: 'oidc', subject: 'sub-ada', email: 'ada@example.com' },
      FIXED_NOW,
    );
    const make = (hash: string, expiresAt: number, at: number) =>
      h.storage.sessions.create(
        {
          userId: person.id,
          identityId: identity.id,
          provider: 'oidc',
          secretHash: hash,
          authenticatedAt: at,
          expiresAt,
        },
        at,
      );
    const expired = await make('a'.repeat(64), FIXED_NOW - 1, FIXED_NOW - 60_000);
    const idle = await make('b'.repeat(64), FIXED_NOW + 3_600_000, FIXED_NOW - 40 * 60_000);
    const live = await make('c'.repeat(64), FIXED_NOW + 3_600_000, FIXED_NOW - 60_000);
    await purgeAudit(h.storage, 90, FIXED_NOW, 1000, 30 * 60_000);
    expect(await h.storage.sessions.get(expired?.id ?? '')).toBeUndefined();
    expect(await h.storage.sessions.get(idle?.id ?? '')).toBeUndefined();
    expect(await h.storage.sessions.get(live?.id ?? '')).toBeDefined();
  });

  it('refuses nonsense settings', async () => {
    const h = await harness();
    await expect(purgeAudit(h.storage, 0, FIXED_NOW)).rejects.toThrow(RangeError);
    await expect(purgeAudit(h.storage, 90, FIXED_NOW, 0)).rejects.toThrow(RangeError);
  });
});
