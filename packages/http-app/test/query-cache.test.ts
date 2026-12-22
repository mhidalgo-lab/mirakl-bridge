// SPDX-License-Identifier: Apache-2.0
// The query cache on a team server (ADR-0025): off unless configured, shared only between callers of one credential,
// with each grant's shop allowlist applied to cached answers, and nothing served to a caller who has lost access.
import { describe, expect, it } from 'vitest';
import { FAKE_OPERATOR_KEY } from '../../core/test/harness/index.ts';
import { type Harness, harness, type Seeded, textOf } from './helpers.ts';

const HEADER = 'X-Mirakl-Authorization';

async function callTool(
  h: Harness,
  seeded: Seeded,
  name: string,
  args: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  const client = await h.connect(seeded, 'modern', headers);
  const result = await client.callTool({ name, arguments: args });
  await client.close();
  return {
    text: textOf(result),
    isError: (result as { isError?: boolean }).isError === true,
    meta: (result._meta?.['mirakl-bridge/result'] ?? {}) as Record<string, unknown>,
    items: (result.structuredContent as { items?: { shop_id?: number }[] } | undefined)?.items ?? [],
  };
}

const requests = (h: Harness, path: string) => h.fake.requests.filter((r) => r.url.includes(path)).length;

describe('the query cache on a team server', () => {
  it('is off unless configured', async () => {
    const h = await harness();
    const s = await h.seed();
    await callTool(h, s, 'list_hierarchies');
    const again = await callTool(h, s, 'list_hierarchies');
    expect(requests(h, '/hierarchies')).toBe(2);
    expect(again.meta['cache']).toBeUndefined();
  });

  it('answers a later request from memory and says so', async () => {
    const h = await harness({ config: { cache: true } });
    const s = await h.seed();
    await callTool(h, s, 'list_hierarchies');
    h.clock.advance(7_000);
    const again = await callTool(h, s, 'list_hierarchies');
    expect(requests(h, '/hierarchies')).toBe(1);
    expect(again.meta['cache']).toEqual({ hits: 1, ageSeconds: 7 });
  });

  it('keeps two credentials apart', async () => {
    const h = await harness({ config: { cache: true } });
    const a = await h.seed({ slug: 'first' });
    const b = await h.seed({ slug: 'second' });
    await callTool(h, a, 'list_hierarchies');
    const other = await callTool(h, b, 'list_hierarchies');
    expect(requests(h, '/hierarchies')).toBe(2);
    expect(other.meta['cache']).toBeUndefined();
  });

  it('applies a grant’s shop allowlist to what another grant’s call cached', async () => {
    const h = await harness({ config: { cache: true } });
    const all = await h.seed({ slug: 'team' });
    const { workspace } = all;
    const narrowed = await h.seed({ slug: 'narrow', shopIds: [2002] });
    // The same list, read by each: the narrowed caller never sees another shop.
    const everyShop = await callTool(h, all, 'list_shops');
    expect(everyShop.items.length).toBeGreaterThan(1);
    const only = await callTool(h, narrowed, 'list_shops');
    const again = await callTool(h, narrowed, 'list_shops');
    for (const answer of [only, again]) expect(answer.items.map((s) => s.shop_id)).toEqual([2002]);
    expect(again.meta['cache']).toBeDefined();
    expect(workspace.slug).toBe('team');
  });

  it('serves nothing to a revoked token or a removed grant', async () => {
    const h = await harness({ config: { cache: true } });
    const s = await h.seed();
    await callTool(h, s, 'list_hierarchies');
    await h.storage.grants.delete(s.grantId, h.clock.now());
    await expect(callTool(h, s, 'list_hierarchies')).rejects.toBeDefined();
  });

  it('gives a pass-through caller nothing that another key was answered', async () => {
    const h = await harness({ config: { cache: true, passThrough: true } });
    const s = await h.seed({ mode: 'pass-through' });
    await callTool(h, s, 'list_hierarchies', {}, { [HEADER]: FAKE_OPERATOR_KEY });
    const wrong = await callTool(h, s, 'list_hierarchies', {}, { [HEADER]: 'mb-test-wrong-key-0a1b2c3d' });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).not.toContain('hierarch');
    expect(requests(h, '/hierarchies')).toBe(2);
  });
});
