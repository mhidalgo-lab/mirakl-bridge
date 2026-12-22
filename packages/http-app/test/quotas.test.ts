// SPDX-License-Identifier: Apache-2.0
// Per-grant quotas on the MCP route (ADR-0028).

import { hashToken, newToken } from '@mirakl-bridge/auth';
import type { Storage } from '@mirakl-bridge/storage';
import { openSqliteStorage } from '@mirakl-bridge/storage-sqlite';
import { describe, expect, it } from 'vitest';
import { FAKE_SELLER_KEY } from '../../core/test/harness/index.ts';
import { FIXED_NOW, type Harness, harness, PUBLIC_URL, rpc, type Seeded, textOf } from './helpers.ts';

/** FIXED_NOW is 2027-01-15T08:00:00Z. */
const HOUR = 3_600_000;
const NEXT_DAY = '2027-01-16T00:00:00Z';
const NEXT_MONTH = '2027-02-01T00:00:00Z';

interface Answer {
  readonly status: number;
  readonly text: string;
  readonly isError: boolean;
  readonly code: string | undefined;
  readonly structured: Record<string, unknown> | undefined;
}

let nextId = 1;
async function send(
  h: Harness,
  s: Seeded,
  method: string,
  params: unknown,
  token = s.token,
  headers: Record<string, string> = {},
): Promise<Answer> {
  const res = await h.mcp(`/w/${s.slug}/mcp`, token, rpc(method, params, nextId++), headers);
  const body = await res.text();
  const data = body.startsWith('{') ? body : (/^data: (.*)$/m.exec(body)?.[1] ?? '{}');
  const msg = JSON.parse(data) as {
    result?: {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      _meta?: Record<string, { code?: string }>;
    };
  };
  return {
    status: res.status,
    text: textOf(msg.result ?? {}),
    isError: msg.result?.isError === true,
    code: msg.result?._meta?.['mirakl-bridge/error']?.code,
    structured: msg.result?.structuredContent,
  };
}

const call = (h: Harness, s: Seeded, name = 'whoami', args: object = { probe: false }, token?: string) =>
  send(h, s, 'tools/call', { name, arguments: args }, token);

const usage = async (h: Harness, s: Seeded) =>
  (await h.storage.quotas.usage([s.grantId], h.clock.now())).get(s.grantId);

const setWorkspace = (h: Harness, s: Seeded, quotas: object) =>
  h.storage.workspaces.update(s.workspace.id, { quotas: quotas as never });

const secondDevice = async (h: Harness, s: Seeded): Promise<string> => {
  const token = newToken('device');
  await h.storage.tokens.create(
    {
      kind: 'device',
      userId: s.userId,
      workspaceId: s.workspace.id,
      name: 'phone',
      hash: await hashToken(token),
    },
    h.clock.now(),
  );
  return token;
};

const person = async (h: Harness, s: Seeded): Promise<{ seeded: Seeded; token: string }> => {
  const user = await h.storage.users.create(
    { name: 'Second', email: 'second@example.test', role: 'member' },
    FIXED_NOW,
  );
  const grant = await h.storage.grants.create(
    {
      workspaceId: s.workspace.id,
      userId: user.id,
      groups: ['core', 'orders'],
      customerData: false,
      accounting: false,
    },
    FIXED_NOW,
  );
  const token = newToken('device');
  await h.storage.tokens.create(
    {
      kind: 'device',
      userId: user.id,
      workspaceId: s.workspace.id,
      name: 'laptop',
      hash: await hashToken(token),
    },
    FIXED_NOW,
  );
  return { seeded: { ...s, userId: user.id, grantId: grant.id }, token };
};

/** Every storage method call, by name. */
function counted(inner: Storage): { storage: Storage; names: string[] } {
  const names: string[] = [];
  const wrap = <T extends object>(o: T, path: string): T =>
    new Proxy(o, {
      get(target, key, receiver) {
        const v = Reflect.get(target, key, receiver);
        const name = path === '' ? String(key) : `${path}.${String(key)}`;
        if (typeof v === 'function')
          return (...args: unknown[]) => {
            names.push(name);
            return (v as (...a: unknown[]) => unknown).apply(target, args);
          };
        return v !== null && typeof v === 'object' ? wrap(v, name) : v;
      },
    });
  return { storage: wrap(inner, ''), names };
}

describe('tool call quotas', () => {
  it('leaves a grant without a quota exactly as before: nothing counted, nothing extra stored', async () => {
    const c = counted(openSqliteStorage(':memory:'));
    const h = await harness({ storage: c.storage });
    const s = await h.seed();
    await call(h, s);
    c.names.length = 0;
    const answer = await call(h, s);
    expect(answer.isError).toBe(false);
    expect(answer.structured).not.toHaveProperty('quota');
    expect(c.names.filter((n) => n.startsWith('quotas.'))).toEqual([]);
    expect(c.names).toContain('audit.append');
    expect(await usage(h, s)).toBeUndefined();
  });

  it('adds one storage statement to a call: the charge, and the audit row carries the settlement', async () => {
    const c = counted(openSqliteStorage(':memory:'));
    const h = await harness({ storage: c.storage });
    const s = await h.seed();
    await call(h, s);
    c.names.length = 0;
    await call(h, s, 'search_orders', { limit: 2 });
    const without = [...c.names];
    await setWorkspace(h, s, { callsPerDay: 100, upstreamPerDay: 1000 });
    c.names.length = 0;
    await call(h, s, 'search_orders', { limit: 2 });
    const added = [...c.names];
    expect(added.filter((n) => n === 'quotas.charge')).toHaveLength(1);
    // search_orders declares what it makes, so there is nothing to settle and the audit row is the same append.
    expect(added.length).toBe(without.length + 1);
    // A call that makes fewer requests than declared settles in the audit row's batch: still one more.
    c.names.length = 0;
    await call(h, s);
    expect(c.names.filter((n) => n.startsWith('quotas.') || n === 'audit.append')).toEqual([
      'quotas.charge',
      'quotas.settle',
    ]);
  });

  it('refuses the call over the daily quota with the quota and its reset, and serves it the next day', async () => {
    const h = await harness();
    const s = await h.seed();
    await setWorkspace(h, s, { callsPerDay: 2 });
    expect((await call(h, s)).isError).toBe(false);
    expect((await call(h, s)).isError).toBe(false);
    const before = h.fake.requests.length;
    const refused = await call(h, s, 'search_orders', {});
    expect(refused).toMatchObject({ status: 200, isError: true, code: 'MB_QUOTA_EXCEEDED' });
    expect(refused.text).toContain('daily tool call quota');
    expect(refused.text).toContain('limit 2');
    expect(refused.text).toContain(NEXT_DAY);
    expect(h.fake.requests.length).toBe(before);
    h.clock.advance(16 * HOUR);
    expect((await call(h, s)).isError).toBe(false);
  });

  it('names the monthly quota when it is the one that holds, across day changes', async () => {
    const h = await harness();
    const s = await h.seed();
    await setWorkspace(h, s, { callsPerDay: 2, callsPerMonth: 3 });
    await call(h, s);
    await call(h, s);
    h.clock.advance(24 * HOUR);
    expect((await call(h, s)).isError).toBe(false);
    const refused = await call(h, s);
    expect(refused.text).toContain('monthly tool call quota');
    expect(refused.text).toContain(NEXT_MONTH);
    h.clock.advance(17 * 24 * HOUR);
    expect((await call(h, s)).isError).toBe(false);
  });

  it.each([1, 2, 3, 4, 5])('cannot be passed by a body behind %i byte-order marks', async (marks) => {
    const h = await harness();
    const s = await h.seed();
    await setWorkspace(h, s, { callsPerDay: 1 });
    expect((await call(h, s)).isError).toBe(false);
    const used = await usage(h, s);
    const upstream = h.fake.requests.length;
    const res = await h.app.request(`${PUBLIC_URL}/w/${s.slug}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${s.token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body:
        '\uFEFF'.repeat(marks) +
        JSON.stringify(rpc('tools/call', { name: 'search_orders', arguments: {} }, 99)),
    });
    // Either the body is read and the quota refuses the call, or it is not JSON and nothing is called.
    expect(await res.text()).toMatch(/MB_QUOTA_EXCEEDED|-32700/);
    expect(h.fake.requests.length).toBe(upstream);
    expect(await usage(h, s)).toEqual(used);
  });

  it('gives the last unit to one of two concurrent callers', async () => {
    const h = await harness();
    const s = await h.seed();
    const phone = await secondDevice(h, s);
    await setWorkspace(h, s, { callsPerDay: 1 });
    const answers = await Promise.all([call(h, s), call(h, s, 'whoami', { probe: false }, phone)]);
    expect(answers.map((a) => a.isError).sort()).toEqual([false, true]);
    expect((await usage(h, s))?.callsDay).toBe(1);
  });

  it('counts tool calls only: discovery, listing, ping, prompts and unoffered tools stay open', async () => {
    const h = await harness();
    const s = await h.seed();
    await setWorkspace(h, s, { callsPerDay: 1 });
    await call(h, s);
    for (const [method, params] of [
      [
        'initialize',
        { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
      ],
      ['ping', {}],
      ['tools/list', {}],
      ['prompts/list', {}],
      ['resources/list', {}],
    ] as const) {
      const answer = await send(h, s, method, params);
      expect(answer.status, method).toBe(200);
      expect(answer.code, method).toBeUndefined();
    }
    await send(h, s, 'tools/call', { name: 'no_such_tool', arguments: {} });
    expect((await usage(h, s))?.callsDay).toBe(1);
    const client = await h.connect(s, 'modern');
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    const refused = await client.callTool({ name: 'whoami', arguments: { probe: false } });
    expect(textOf(refused)).toContain('MB_QUOTA_EXCEEDED');
    await client.close();
  });

  it('writes one audit row per grant and minute for refusals', async () => {
    const h = await harness();
    const s = await h.seed();
    await setWorkspace(h, s, { callsPerDay: 1 });
    for (let i = 0; i < 6; i++) await call(h, s);
    let rows = (await h.storage.audit.list()).items.filter((r) => r.errorCode === 'MB_QUOTA_EXCEEDED');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'tool',
      action: 'whoami',
      outcome: 'refused',
      userId: s.userId,
      upstreamRequests: 0,
    });
    h.clock.advance(61_000);
    await call(h, s);
    rows = (await h.storage.audit.list()).items.filter((r) => r.errorCode === 'MB_QUOTA_EXCEEDED');
    expect(rows).toHaveLength(2);
  });

  it('fails closed when a set quota cannot be checked', async () => {
    const inner = openSqliteStorage(':memory:');
    let broken = false;
    const storage: Storage = {
      ...inner,
      quotas: {
        ...inner.quotas,
        charge: (...a) => (broken ? Promise.reject(new Error('down')) : inner.quotas.charge(...a)),
      },
    };
    const h = await harness({ storage });
    const s = await h.seed();
    await setWorkspace(h, s, { callsPerDay: 100 });
    broken = true;
    const before = h.fake.requests.length;
    const res = await h.mcp(
      `/w/${s.slug}/mcp`,
      s.token,
      rpc('tools/call', { name: 'search_orders', arguments: {} }),
    );
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('5');
    expect(h.fake.requests.length).toBe(before);
  });

  it('keeps people, grants and workspaces apart, and applies a grant override over the default', async () => {
    const h = await harness();
    const a = await h.seed({ slug: 'harbor-lane' });
    const b = await h.seed({ slug: 'pine-shop' });
    await setWorkspace(h, a, { callsPerDay: 1 });
    const second = await person(h, a);
    expect((await call(h, a)).isError).toBe(false);
    expect((await call(h, a)).isError).toBe(true);
    expect((await call(h, second.seeded, 'whoami', { probe: false }, second.token)).isError).toBe(false);
    expect((await call(h, b)).isError).toBe(false);
    expect((await call(h, b)).isError).toBe(false);
    // Relax one person, tighten nothing else.
    await h.storage.grants.update(a.grantId, { quotas: { callsPerDay: 3 } });
    expect((await call(h, a)).isError).toBe(false);
    await h.storage.grants.update(a.grantId, { quotas: { callsPerDay: 'unlimited' } });
    expect((await call(h, a)).isError).toBe(false);
    expect((await call(h, a)).isError).toBe(false);
    expect((await call(h, second.seeded, 'whoami', { probe: false }, second.token)).isError).toBe(true);
    // Tighten a person of a workspace with no default.
    await h.storage.grants.update(b.grantId, { quotas: { callsPerDay: 1 } });
    expect((await call(h, b)).isError).toBe(false);
    expect((await call(h, b)).isError).toBe(true);
  });

  it('applies to pass-through workspaces', async () => {
    const h = await harness({ config: { passThrough: true } });
    const s = await h.seed({ slug: 'open-one', mode: 'pass-through', role: 'seller' });
    await setWorkspace(h, s, { callsPerDay: 1 });
    const headers = { 'x-mirakl-authorization': FAKE_SELLER_KEY };
    const params = { name: 'whoami', arguments: { probe: false } };
    expect((await send(h, s, 'tools/call', params, s.token, headers)).isError).toBe(false);
    expect((await send(h, s, 'tools/call', params, s.token, headers)).code).toBe('MB_QUOTA_EXCEEDED');
    const refusal = (await h.storage.audit.list()).items.find((r) => r.errorCode === 'MB_QUOTA_EXCEEDED');
    expect(refusal?.passThrough).toBe(true);
  });
});

describe('upstream request quotas', () => {
  it('reserves the declared cost and then counts what the call really made', async () => {
    const h = await harness();
    const s = await h.seed();
    await setWorkspace(h, s, { upstreamPerDay: 1000 });
    await call(h, s); // declares 2, makes none
    expect(await usage(h, s)).toMatchObject({ callsDay: 1, upstreamDay: 0 });
    const before = h.fake.requests.length;
    await call(h, s, 'search_orders', { limit: 2 });
    await call(h, s, 'get_order', { order_id: 'ORD-1001-A' });
    expect((await usage(h, s))?.upstreamDay).toBe(h.fake.requests.length - before);
    const rows = (await h.storage.audit.list()).items.filter((r) => r.kind === 'tool');
    expect(rows.reduce((n, r) => n + (r.upstreamRequests ?? 0), 0)).toBe(h.fake.requests.length - before);
  });

  it('refuses a call whose declared cost no longer fits, without sending anything', async () => {
    const h = await harness();
    const s = await h.seed();
    await setWorkspace(h, s, { upstreamPerDay: 1 });
    const before = h.fake.requests.length;
    const refused = await call(h, s, 'whoami', { probe: true });
    expect(refused.code).toBe('MB_QUOTA_EXCEEDED');
    expect(refused.text).toContain('may make up to 2 Mirakl requests');
    expect(refused.text).toContain('has 1 left');
    expect(h.fake.requests.length).toBe(before);
    await setWorkspace(h, s, { upstreamPerDay: 3 });
    expect((await call(h, s, 'search_orders', { limit: 2 })).isError).toBe(false); // reserves 3, makes 1
    expect((await call(h, s, 'whoami', { probe: true })).isError).toBe(false); // reserves 2, makes 2
    const full = await call(h, s, 'whoami', { probe: true });
    expect(full.text).toContain('daily Mirakl request quota on this workspace is used up (limit 3)');
  });

  it('is never overshot by concurrent calls that make no retry', async () => {
    const h = await harness();
    const s = await h.seed();
    await setWorkspace(h, s, { upstreamPerDay: 7 });
    const before = h.fake.requests.length;
    const answers = await Promise.all(
      Array.from({ length: 12 }, () => call(h, s, 'search_orders', { limit: 2 })),
    );
    const made = h.fake.requests.length - before;
    expect(made).toBeLessThanOrEqual(7);
    expect(answers.filter((a) => !a.isError)).toHaveLength(made);
    expect(answers.some((a) => a.code === 'MB_QUOTA_EXCEEDED')).toBe(true);
    expect((await usage(h, s))?.upstreamDay).toBe(made);
  });

  it('gives the reservation back when the protocol refuses the request before the tool runs', async () => {
    const h = await harness();
    const s = await h.seed();
    await setWorkspace(h, s, { upstreamPerDay: 10 });
    const res = await h.mcp(
      `/w/${s.slug}/mcp`,
      s.token,
      rpc('tools/call', { name: 'search_orders', arguments: {} }),
      { 'mcp-protocol-version': '1999-01-01' },
    );
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await usage(h, s)).toMatchObject({ callsDay: 1, upstreamDay: 0 });
  });
});

describe('whoami', () => {
  it('shows what is left of each quota that is set', async () => {
    const h = await harness();
    const s = await h.seed();
    await setWorkspace(h, s, { callsPerDay: 5, upstreamPerMonth: 100 });
    await call(h, s);
    const answer = await call(h, s);
    expect(answer.structured?.['quota']).toEqual([
      { metric: 'calls', period: 'day', limit: 5, remaining: 3, resetsAt: NEXT_DAY },
      // whoami declares two requests; with probe off it makes none, and they are given back afterwards.
      { metric: 'upstream', period: 'month', limit: 100, remaining: 98, resetsAt: NEXT_MONTH },
    ]);
    expect(answer.text).toContain('3 of 5 tool calls left this day');
  });
});
