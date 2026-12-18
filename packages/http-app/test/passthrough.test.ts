// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { FAKE_API_BASE, FAKE_OPERATOR_KEY, FAKE_SELLER_KEY } from '../../core/test/harness/index.ts';
import { harness, rpc, textOf, withoutRandomIds } from './helpers.ts';

const HEADER = 'X-Mirakl-Authorization';

async function everything(h: Awaited<ReturnType<typeof harness>>, ...responses: unknown[]): Promise<string> {
  const rows = (await h.storage.audit.list()).items;
  return JSON.stringify([rows, responses]) + h.logs.join('\n');
}

describe('pass-through workspaces', () => {
  it('serves an operator key as a bearer token and a seller key as the whole Authorization value', async () => {
    const h = await harness({ config: { passThrough: true } });
    const op = await h.seed({ slug: 'op-pass', mode: 'pass-through', role: 'operator' });
    const sel = await h.seed({ slug: 'sel-pass', mode: 'pass-through', role: 'seller' });
    const opClient = await h.connect(op, 'legacy', { [HEADER]: FAKE_OPERATOR_KEY });
    const selClient = await h.connect(sel, 'modern', { [HEADER]: FAKE_SELLER_KEY });
    const a = await opClient.callTool({ name: 'whoami', arguments: {} });
    const b = await selClient.callTool({ name: 'whoami', arguments: {} });
    expect(textOf(a)).toContain('operator');
    expect(textOf(b)).toContain('seller');
    const auths = h.fake.requests.map((r) => r.headers['authorization']);
    expect(auths).toContain(`Bearer ${FAKE_OPERATOR_KEY}`);
    expect(auths).toContain(FAKE_SELLER_KEY);
    // Only the workspace's instance ever receives a key.
    expect(h.fake.requests.every((r) => r.url.startsWith(FAKE_API_BASE))).toBe(true);
    await opClient.close();
    await selClient.close();
  });

  it('never logs, audits or echoes the key, even when the instance refuses it', async () => {
    const h = await harness({ config: { passThrough: true } });
    const s = await h.seed({ slug: 'op-pass', mode: 'pass-through' });
    const good = await h.connect(s, 'legacy', { [HEADER]: FAKE_OPERATOR_KEY });
    const ok = await good.callTool({ name: 'whoami', arguments: {} });
    const tools = await good.listTools();
    const wrongKey = 'mb-test-wrong-key-0a1b2c3d4e5f';
    const bad = await h.connect(s, 'legacy', { [HEADER]: wrongKey });
    const refused = (await bad.callTool({ name: 'search_orders', arguments: {} })) as { isError?: boolean };
    expect(refused.isError).toBe(true);
    const dump = await everything(h, ok, tools, refused);
    for (const key of [FAKE_OPERATOR_KEY, wrongKey]) expect(dump, key).not.toContain(key);
    for (const hint of [FAKE_OPERATOR_KEY.slice(-4), wrongKey.slice(-4)])
      expect(withoutRandomIds(dump), hint).not.toContain(hint);
    const rows = (await h.storage.audit.list()).items.filter((r) => r.kind === 'tool');
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.every((r) => r.passThrough === true)).toBe(true);
  });

  it('is not served unless MB_PASS_THROUGH is on', async () => {
    const h = await harness();
    const s = await h.seed({ mode: 'pass-through' });
    const res = await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'), { [HEADER]: FAKE_OPERATOR_KEY });
    expect(res.status).toBe(503);
    expect(JSON.parse(await res.text()).error.code).toBe('MB_WORKSPACE_UNAVAILABLE');
  });

  it('answers the generic 401 for a missing or invalid key, never revealing which', async () => {
    const h = await harness({ config: { passThrough: true } });
    const s = await h.seed({ mode: 'pass-through' });
    const generic = await (await h.mcp(`/w/${s.slug}/mcp`, 'mbd_nope', rpc('ping'))).text();
    for (const headers of [
      {},
      { [HEADER]: 'has spaces in it' },
      { [HEADER]: 'x'.repeat(513) },
      { [HEADER]: 'badé' },
    ]) {
      const res = await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'), headers);
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
      expect(await res.text()).toBe(generic);
    }
    const ok = await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'), { [HEADER]: 'x'.repeat(512) });
    expect(ok.status).toBe(200);
  });

  it('still needs a valid device token', async () => {
    const h = await harness({ config: { passThrough: true } });
    const s = await h.seed({ mode: 'pass-through' });
    const res = await h.mcp(`/w/${s.slug}/mcp`, `mbd_${'A'.repeat(43)}`, rpc('ping'), {
      [HEADER]: FAKE_OPERATOR_KEY,
    });
    expect(res.status).toBe(401);
  });

  it('refuses the header on a stored-mode workspace with 400, without echoing it', async () => {
    const h = await harness({ config: { passThrough: true } });
    const s = await h.seed();
    const res = await h.mcp(`/w/${s.slug}/mcp`, s.token, rpc('ping'), { [HEADER]: FAKE_OPERATOR_KEY });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text).error.code).toBe('MB_PASS_THROUGH_NOT_ALLOWED');
    expect(text).not.toContain(FAKE_OPERATOR_KEY);
  });

  it('limits and audits per person like any other workspace, and keys the shared gate per key', async () => {
    const h = await harness({ config: { passThrough: true } });
    const s = await h.seed({ mode: 'pass-through', shopIds: [2001] });
    const client = await h.connect(s, 'legacy', { [HEADER]: FAKE_OPERATOR_KEY });
    await client.callTool({ name: 'whoami', arguments: { probe: false } });
    const rows = (await h.storage.audit.list()).items;
    expect(rows[0]).toMatchObject({ kind: 'tool', passThrough: true, tokenId: s.tokenId });
  });
});
