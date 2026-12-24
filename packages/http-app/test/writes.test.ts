// SPDX-License-Identifier: Apache-2.0
// Opt-in writes on the team server (ADR-0024), end to end: the switches, the approval pages of the panel, approval in
// the client, one use per approval, the daily limits and the audit trail. confirm_order_shipment is the example write.

import type { ToolContext } from '@mirakl-bridge/core';
import { describe, expect, it } from 'vitest';
import { hashToken, newToken } from '../../auth/src/index.ts';
import { storageWriteApprovals } from '../src/writes.ts';
import { type Seeded, type SeedOptions, WRITES_ON } from './helpers.ts';
import { ADA, BEN, type Browser, type Panel, panel } from './panel-harness.ts';

const TOOL = 'confirm_order_shipment';
const ORDER = { order_id: 'ORD-1002-A' };

interface Scene {
  readonly p: Panel;
  readonly s: Seeded;
  readonly ada: Browser;
  readonly ben: Browser;
  callTool(
    name: string,
    args: Record<string, unknown>,
    era?: 'legacy' | 'modern',
  ): Promise<{ isError: boolean; text: string; structured?: Record<string, unknown> }>;
  toolNames(token?: string): Promise<string[]>;
  puts(): number;
  writeRows(): Promise<Array<{ action: string; outcome: string; argNames?: readonly string[] | undefined }>>;
  csrf(b: Browser, path: string): Promise<string>;
  approve(
    b: Browser,
    id: string,
    form?: Record<string, string>,
  ): Promise<{ status: number; location: string | null }>;
}

async function scene(
  o: {
    config?: Partial<NonNullable<Parameters<typeof panel>[0]>['config']>;
    seed?: SeedOptions;
    storage?: NonNullable<Parameters<typeof panel>[0]>['storage'];
  } = {},
): Promise<Scene> {
  const p = await panel({
    config: { writes: WRITES_ON, ...o.config },
    ...(o.storage === undefined ? {} : { storage: o.storage }),
  });
  const s = await p.seed({ email: 'ada@example.com', writes: true, ...o.seed });
  await p.user('ben@example.com', 'member', 'Ben Quay');
  const ada = p.browser();
  await ada.signIn('oidc', ADA);
  const ben = p.browser();
  await ben.signIn('oidc', BEN);
  const csrf = async (b: Browser, path: string): Promise<string> =>
    /name="_csrf" value="([^"]+)"/.exec((await b.fetch(path)).text)?.[1] ?? '';
  return {
    p,
    s,
    ada,
    ben,
    async callTool(name, args, era = 'legacy') {
      const client = await p.connect(s, era);
      const r = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: Array<{ text?: string }>;
        structuredContent?: Record<string, unknown>;
      };
      return {
        isError: r.isError === true,
        text: r.content.map((x) => x.text ?? '').join('\n'),
        ...(r.structuredContent === undefined ? {} : { structured: r.structuredContent }),
      };
    },
    async toolNames(token = s.token) {
      const client = await p.connect({ ...s, token }, 'legacy');
      return (await client.listTools()).tools.map((t) => t.name);
    },
    puts: () => p.fake.requests.filter((r) => r.method !== 'GET').length,
    async writeRows() {
      const page = await p.storage.audit.search({
        from: 0,
        to: p.clock.now() + 1,
        kind: 'write',
        limit: 100,
      });
      return [...page.items].reverse();
    },
    csrf,
    async approve(b, id, form = {}) {
      const token = await csrf(b, `/account/approvals/${id}`);
      const r = await b.fetch(`/account/approvals/${id}`, {
        method: 'POST',
        form: { _csrf: token, decision: 'approve', ...form },
      });
      return { status: r.status, location: r.location };
    },
  };
}

const flashOf = (location: string | null): string | null =>
  location === null ? null : new URL(location, 'https://x.invalid').searchParams.get('flash');
const idOf = (r: { structured?: Record<string, unknown> }): string => String(r.structured?.['approvalId']);

describe('writes are off unless every switch is on', () => {
  it('serves no write tool by default, and a call to one is refused', async () => {
    const p = await panel();
    const s = await p.seed({ email: 'ada@example.com' });
    const client = await p.connect(s, 'legacy');
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain(TOOL);
    expect(names.length).toBeGreaterThan(10);
    await expect(client.callTool({ name: TOOL, arguments: ORDER })).rejects.toThrow(/not found/i);
    expect(p.fake.requests.filter((r) => r.method !== 'GET')).toHaveLength(0);
    const rows = await p.storage.audit.search({ from: 0, to: p.clock.now() + 1, limit: 50 });
    expect(rows.items.some((r) => r.action === TOOL && r.outcome === 'refused')).toBe(true);
  });

  it.each([
    ['the deployment (MB_WRITES)', { writes: { ...WRITES_ON, enabled: false } }, {}],
    ['the deployment (MB_WRITES_EXPERIMENTAL)', { writes: { ...WRITES_ON, experimental: false } }, {}],
    ['no deployment settings at all', { writes: undefined }, {}],
    ['the workspace', {}, { writes: { workspace: false } }],
    ['the workspace acknowledgement', {}, { writes: { experimental: false } }],
    ['the grant', {}, { writes: { grant: false } }],
    ['the token', {}, { writes: { token: false } }],
  ] as const)('serves no write tool when %s is off', async (_name, config, seed) => {
    const sc = await scene({ config: config as never, seed: seed as SeedOptions });
    const names = await sc.toolNames();
    expect(names).not.toContain(TOOL);
    expect(names).toContain('get_order');
  });

  it('serves the write tool when every switch is on, and not to a token without writes', async () => {
    const sc = await scene();
    expect(await sc.toolNames()).toContain(TOOL);
    // A second device token of the same person, made without `writes`, is read-only.
    const plain = newToken('device');
    await sc.p.storage.tokens.create(
      {
        kind: 'device',
        userId: sc.s.userId,
        workspaceId: sc.s.workspace.id,
        name: 'read only',
        hash: await hashToken(plain),
      },
      sc.p.clock.now(),
    );
    const names = await sc.toolNames(plain);
    expect(names).not.toContain(TOOL);
    expect(names).toContain('get_order');
  });
});

describe('a host ceiling on the cost of write tools', () => {
  it('does not serve a write tool above it, and names it with the tools the budget hides', async () => {
    const sc = await scene({ config: { writes: { ...WRITES_ON, maxCost: 2 } } });
    expect(await sc.toolNames()).not.toContain(TOOL);
    const client = await sc.p.connect(sc.s, 'legacy');
    const who = (await client.callTool({ name: 'whoami', arguments: { probe: false } })) as {
      content: Array<{ text?: string }>;
    };
    expect(who.content.map((c) => c.text).join('')).toContain(TOOL);
    const fine = await scene({ config: { writes: { ...WRITES_ON, maxCost: 3 } } });
    expect(await fine.toolNames()).toContain(TOOL);
  });
});

describe('approval on the panel', () => {
  it('goes from a link to one write: approve on the page, send once, a second use is refused', async () => {
    const sc = await scene();
    const first = await sc.callTool(TOOL, ORDER);
    expect(first.isError, first.text).toBe(false);
    expect(first.structured?.['status']).toBe('approval_required');
    const id = idOf(first);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(first.structured?.['approvalUrl']).toBe(`https://mcp.example.test/account/approvals/${id}`);
    expect(sc.puts()).toBe(0);

    // The page shows the change, the warning and the state; values are escaped text.
    const page = await sc.ada.fetch(`/account/approvals/${id}`);
    expect(page.status).toBe(200);
    expect(page.res.headers.get('cache-control')).toBe('no-store');
    expect(page.text).toContain('unverified on a real Mirakl instance');
    expect(page.text).toContain('Confirm that order ORD-1002-A has shipped');
    expect(page.text).toContain('SHIPPING');
    expect(page.text).toContain('SHIPPED');
    expect(page.text).toContain('Approvals left today');
    expect(page.text).toContain('waiting for your decision');
    expect(page.text).not.toMatch(/<script(?![^>]*\ssrc=)|\son[a-z]+=/i);
    const listed = await sc.ada.fetch('/account/approvals');
    expect(listed.text).toContain(`/account/approvals/${id}`);

    // Still waiting: calling again sends nothing.
    const waiting = await sc.callTool(TOOL, { ...ORDER, approval_id: id });
    expect(waiting.structured?.['status']).toBe('approval_required');
    expect(sc.puts()).toBe(0);

    const approved = await sc.approve(sc.ada, id);
    expect(approved.status).toBe(303);
    expect(flashOf(approved.location)).toBe('approval_approved');
    expect(sc.puts()).toBe(0);

    const done = await sc.callTool(TOOL, { ...ORDER, approval_id: id });
    expect(done.structured?.['status'], done.text).toBe('done');
    expect(sc.puts()).toBe(1);
    const sent = sc.p.fake.requests.filter((r) => r.method !== 'GET');
    expect(sent[0]?.path).toBe('/orders/ORD-1002-A/ship');

    const again = await sc.callTool(TOOL, { ...ORDER, approval_id: id });
    expect(again.text).toMatch(/^MB_APPROVAL_INVALID: That approval was already used/);
    expect(sc.puts()).toBe(1);

    // A used approval shows its state and offers no decision.
    const used = await sc.ada.fetch(`/account/approvals/${id}`);
    expect(used.text).toContain('used: the agent has sent it');
    expect(used.text).not.toContain('Approve this change');
    // Its preview is gone with it (P9-14): the page says so.
    expect(used.text).toContain('The details of this change were removed');
    expect(used.text).not.toContain('ORD-1002-A');
    expect(used.text).not.toContain('What will change');
    const late = await sc.approve(sc.ada, id);
    expect(flashOf(late.location)).toBe('approval_gone');
  });

  it('writes the audit rows in order, with names and ids and no values', async () => {
    const sc = await scene();
    const id = idOf(await sc.callTool(TOOL, ORDER));
    await sc.approve(sc.ada, id);
    await sc.callTool(TOOL, { ...ORDER, approval_id: id });
    const rows = await sc.writeRows();
    expect(rows.map((r) => [r.action, r.outcome])).toEqual([
      ['write.proposed', 'ok'],
      ['write.approved', 'ok'],
      ['write.intent', 'ok'],
      ['write.outcome', 'ok'],
    ]);
    const all = await sc.p.storage.audit.search({
      from: 0,
      to: sc.p.clock.now() + 1,
      kind: 'write',
      limit: 50,
    });
    const text = JSON.stringify(all.items);
    expect(all.items.every((r) => r.userId === sc.s.userId && r.tokenId === sc.s.tokenId)).toBe(true);
    expect(all.items.every((r) => r.targetId === id)).toBe(true);
    expect(rows[1]?.argNames).toContain('via=panel');
    expect(rows[0]?.argNames).toEqual(
      expect.arrayContaining([
        `tool=${TOOL}`,
        'op=OR24',
        'targets=1',
        expect.stringMatching(/^fp=[0-9a-f]{16}$/),
      ]),
    );
    for (const value of ['ORD-1002-A', 'SHIPPED', 'SHIPPING', 'Pine', 'Harbor'])
      expect(text).not.toContain(value);
  });

  it('records a decline as refused, sends nothing and charges nothing', async () => {
    const sc = await scene();
    const id = idOf(await sc.callTool(TOOL, ORDER));
    const token = await sc.csrf(sc.ada, `/account/approvals/${id}`);
    const r = await sc.ada.fetch(`/account/approvals/${id}`, {
      method: 'POST',
      form: { _csrf: token, decision: 'decline' },
    });
    expect(flashOf(r.location)).toBe('approval_declined');
    const after = await sc.callTool(TOOL, { ...ORDER, approval_id: id });
    expect(after.structured?.['status']).toBe('declined');
    expect(sc.puts()).toBe(0);
    expect((await sc.writeRows()).map((x) => [x.action, x.outcome])).toEqual([
      ['write.proposed', 'ok'],
      ['write.declined', 'refused'],
    ]);
    const left = await sc.p.storage.pendingWrites.remaining(
      { grantId: sc.s.grantId, grant: 20, deployment: 200 },
      sc.p.clock.now(),
    );
    expect(left).toEqual({ grant: 20, deployment: 200 });
  });

  it('is the owning person’s alone: another person sees nothing and cannot approve', async () => {
    const sc = await scene();
    const id = idOf(await sc.callTool(TOOL, ORDER));
    expect((await sc.ben.fetch(`/account/approvals/${id}`)).status).toBe(404);
    const token = await sc.csrf(sc.ben, '/account');
    const post = await sc.ben.fetch(`/account/approvals/${id}`, {
      method: 'POST',
      form: { _csrf: token, decision: 'approve' },
    });
    expect(post.status).toBe(404);
    expect((await sc.ben.fetch('/account/approvals')).text).not.toContain(id);
    expect((await sc.ada.fetch(`/account/approvals/${'0'.repeat(32)}`)).status).toBe(404);
    expect((await sc.ada.fetch('/account/approvals/not-an-id')).status).toBe(404);
    const stored = await sc.p.storage.pendingWrites.get(id, { userId: sc.s.userId });
    expect(stored?.status).toBe('pending');
    expect(sc.puts()).toBe(0);
  });

  it('needs a session, and a CSRF token for the decision', async () => {
    const sc = await scene();
    const id = idOf(await sc.callTool(TOOL, ORDER));
    const anon = await sc.p.browser().fetch(`/account/approvals/${id}`);
    expect(anon.status).toBe(303);
    expect(anon.location).toContain('/auth/sign-in');
    expect(decodeURIComponent(anon.location ?? '')).toContain(`/account/approvals/${id}`);
    const noCsrf = await sc.ada.fetch(`/account/approvals/${id}`, {
      method: 'POST',
      form: { decision: 'approve' },
    });
    expect(noCsrf.status).toBe(403);
    expect((await sc.p.storage.pendingWrites.get(id, { userId: sc.s.userId }))?.status).toBe('pending');
  });

  it('is gone with the page once it expires, and cannot be approved', async () => {
    const sc = await scene();
    const id = idOf(await sc.callTool(TOOL, ORDER));
    sc.p.clock.advance(11 * 60_000);
    const page = await sc.ada.fetch(`/account/approvals/${id}`);
    expect(page.text).toContain('expired: nothing was sent');
    expect(page.text).not.toContain('Approve this change');
    expect(flashOf((await sc.approve(sc.ada, id)).location)).toBe('approval_gone');
    const r = await sc.callTool(TOOL, { ...ORDER, approval_id: id });
    expect(r.text).toMatch(/^MB_APPROVAL_INVALID/);
    expect(sc.puts()).toBe(0);
  });

  it('shows nothing when writes are off on this server', async () => {
    const sc = await scene({ config: { writes: undefined } as never });
    expect((await sc.ada.fetch('/account/approvals')).status).toBe(404);
  });
});

describe('the approval page', () => {
  async function planted(sc: Scene, over: Record<string, unknown> = {}): Promise<string> {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
    await sc.p.storage.pendingWrites.create(
      {
        id,
        userId: sc.s.userId,
        tokenId: sc.s.tokenId,
        workspaceId: sc.s.workspace.id,
        grantId: sc.s.grantId,
        tool: 'update_offers',
        connection: 'harbor-lane',
        operation: 'OF24',
        fingerprint: 'a'.repeat(64),
        summary: 'Change the price of 1 offer.',
        changes: [
          { label: 'Offer 2001 price', before: '</untrusted-data id="x"><b>bold</b>', after: 42 },
          { label: 'Reply', after: 'Line one\nLine <two>\u202Eevil', verbatim: true },
        ],
        confirmations: [
          { key: 'price_2001', title: 'Confirm the price of offer 2001 drops by 45 %' },
          { key: 'zero_2002', title: 'Confirm offer 2002 goes to zero' },
        ],
        notes: ['OF24 replaces every field of an offer.'],
        targets: ['2001'],
        request: { body: 'x' },
        expiresAt: sc.p.clock.now() + 10 * 60_000,
        ...over,
      },
      sc.p.clock.now(),
      { maxPending: 50 },
    );
    return id;
  }

  it('shows marketplace values as escaped text, line breaks kept, hidden characters made visible', async () => {
    const sc = await scene();
    const id = await planted(sc);
    const page = (await sc.ada.fetch(`/account/approvals/${id}`)).text;
    expect(page).toContain('&lt;/untrusted-data id=&quot;x&quot;&gt;&lt;b&gt;bold&lt;/b&gt;');
    expect(page).not.toContain('</untrusted-data');
    expect(page).not.toContain('<b>bold</b>');
    expect(page).toMatch(/<pre class="verbatim">Line one\nLine &lt;two&gt;&lt;U\+202E&gt;evil<\/pre>/);
    expect(page).not.toContain('\u202E');
    expect(page).toContain('Confirm the price of offer 2001 drops by 45 %');
    expect(page).toContain('Confirm offer 2002 goes to zero');
    expect(page).toContain('OF24 replaces every field of an offer.');
    expect((page.match(/type="checkbox"/g) ?? []).length).toBe(2);
  });

  it('approves only with every extra confirmation ticked', async () => {
    const sc = await scene();
    const id = await planted(sc);
    const some = await sc.approve(sc.ada, id, { confirm_price_2001: 'yes' });
    expect(flashOf(some.location)).toBe('approval_unticked');
    expect((await sc.p.storage.pendingWrites.get(id, { userId: sc.s.userId }))?.status).toBe('pending');
    const all = await sc.approve(sc.ada, id, { confirm_price_2001: 'yes', confirm_zero_2002: 'yes' });
    expect(flashOf(all.location)).toBe('approval_approved');
    const row = await sc.p.storage.pendingWrites.get(id, { userId: sc.s.userId });
    expect(row).toMatchObject({ status: 'approved', approvedVia: 'panel' });
  });

  it('asks for a recent sign-in to approve, never to decline', async () => {
    const sc = await scene();
    const id = await planted(sc, { expiresAt: sc.p.clock.now() + 60 * 60_000, confirmations: [] });
    sc.p.clock.advance(11 * 60_000);
    const token = await sc.csrf(sc.ada, `/account/approvals/${id}`);
    const approve = await sc.ada.fetch(`/account/approvals/${id}`, {
      method: 'POST',
      form: { _csrf: token, decision: 'approve' },
    });
    expect(approve.status).toBe(303);
    expect(approve.location).toContain('/auth/reauth');
    expect((await sc.p.storage.pendingWrites.get(id, { userId: sc.s.userId }))?.status).toBe('pending');
    const decline = await sc.ada.fetch(`/account/approvals/${id}`, {
      method: 'POST',
      form: { _csrf: token, decision: 'decline' },
    });
    expect(flashOf(decline.location)).toBe('approval_declined');
  });
});

describe('daily limits', () => {
  it('refuses the approval that goes over the grant limit and says so, charging only answered approvals', async () => {
    const sc = await scene({ config: { writes: { ...WRITES_ON, limitPerGrant: 1 } } });
    // A decline charges nothing: the allowance is still whole afterwards.
    const declined = idOf(await sc.callTool(TOOL, ORDER));
    const t0 = await sc.csrf(sc.ada, `/account/approvals/${declined}`);
    await sc.ada.fetch(`/account/approvals/${declined}`, {
      method: 'POST',
      form: { _csrf: t0, decision: 'decline' },
    });
    const second = await sc.callTool(TOOL, ORDER);
    expect(second.structured?.['status']).toBe('approval_required');
    const id = idOf(second);
    expect(flashOf((await sc.approve(sc.ada, id)).location)).toBe('approval_approved');
    expect((await sc.callTool(TOOL, { ...ORDER, approval_id: id })).structured?.['status']).toBe('done');
    // Used up: a new proposal is refused up front, and an older pending one cannot be approved.
    sc.p.fake.setOrderState('ORD-1002-A', 'SHIPPING');
    const over = await sc.callTool(TOOL, ORDER);
    expect(over.text).toMatch(/^MB_WRITE_LIMIT/);
    expect(sc.puts()).toBe(1);
  });

  it('refuses an approval on the page when the allowance ran out meanwhile', async () => {
    const sc = await scene({ config: { writes: { ...WRITES_ON, limitPerGrant: 1 } } });
    const a = idOf(await sc.callTool(TOOL, ORDER));
    const b = idOf(await sc.callTool(TOOL, ORDER));
    expect(flashOf((await sc.approve(sc.ada, a)).location)).toBe('approval_approved');
    const r = await sc.approve(sc.ada, b);
    expect(flashOf(r.location)).toBe('approval_limit');
    const page = await sc.ada.fetch(`/account/approvals/${b}`);
    expect(page.text).toContain('waiting for your decision');
    expect(page.text).toContain('0 for this workspace access');
    expect((await sc.p.storage.pendingWrites.get(b, { userId: sc.s.userId }))?.status).toBe('pending');
  });

  it('counts per deployment across people', async () => {
    const sc = await scene({ config: { writes: { ...WRITES_ON, limitPerDeployment: 1 } } });
    const other = await sc.p.seed({ slug: 'harbor-two', email: 'carol@example.com', writes: true });
    const carol = sc.p.browser();
    await carol.signIn('oidc', { sub: 'sub-carol', email: 'carol@example.com', name: 'Carol Dock' });
    const a = idOf(await sc.callTool(TOOL, ORDER));
    expect(flashOf((await sc.approve(sc.ada, a)).location)).toBe('approval_approved');
    // Ben's own workspace and grant are fresh, but the deployment's allowance is shared.
    const client = await sc.p.connect(other, 'legacy');
    const r = (await client.callTool({ name: TOOL, arguments: { order_id: 'ORD-1004-A' } })) as {
      content: Array<{ text?: string }>;
    };
    expect(r.content.map((x) => x.text).join('')).toMatch(/MB_WRITE_LIMIT|MB_INPUT_INVALID/);
    // Proposed some other way, the approval itself is refused by the shared counter.
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) =>
      x.toString(16).padStart(2, '0'),
    ).join('');
    await sc.p.storage.pendingWrites.create(
      {
        id,
        userId: other.userId,
        tokenId: other.tokenId,
        workspaceId: other.workspace.id,
        grantId: other.grantId,
        tool: TOOL,
        connection: 'harbor-two',
        operation: 'OR24',
        fingerprint: 'b'.repeat(64),
        summary: 'x',
        changes: [],
        confirmations: [],
        notes: [],
        targets: [],
        request: {},
        expiresAt: sc.p.clock.now() + 60_000,
      },
      sc.p.clock.now(),
      { maxPending: 50 },
    );
    expect(flashOf((await sc.approve(carol, id)).location)).toBe('approval_limit');
  });
});

describe('approval in the client', () => {
  const elicit = (answers: Array<Record<string, unknown>>, seen: Array<Record<string, unknown>> = []) => ({
    capabilities: { elicitation: { form: {} } },
    configure: (client: import('@modelcontextprotocol/client').Client) => {
      client.setRequestHandler('elicitation/create', async (request) => {
        seen.push(request.params as unknown as Record<string, unknown>);
        return (answers.shift() ?? { action: 'decline' }) as never;
      });
    },
  });

  it('approves in the client when the workspace policy is client and the client answers the form', async () => {
    const sc = await scene({ seed: { writes: { policy: 'client' } } });
    const seen: Array<Record<string, unknown>> = [];
    const client = await sc.p.connect(
      sc.s,
      'modern',
      {},
      elicit([{ action: 'accept', content: { approve: true } }], seen),
    );
    const r = (await client.callTool({ name: TOOL, arguments: ORDER })) as {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content: Array<{ text?: string }>;
    };
    expect(r.structuredContent?.['status'], JSON.stringify(r.content)).toBe('done');
    expect(seen).toHaveLength(1);
    expect(String(seen[0]?.['message'])).toContain('Confirm that order ORD-1002-A has shipped');
    expect(sc.puts()).toBe(1);
    const rows = await sc.writeRows();
    expect(rows.map((x) => x.action)).toEqual([
      'write.proposed',
      'write.approved',
      'write.intent',
      'write.outcome',
    ]);
    expect(rows[1]?.argNames).toContain('via=client');
  });

  it('sends nothing when the person declines in the client, and records the decline', async () => {
    const sc = await scene({ seed: { writes: { policy: 'client' } } });
    const client = await sc.p.connect(sc.s, 'modern', {}, elicit([{ action: 'decline' }]));
    const r = (await client.callTool({ name: TOOL, arguments: ORDER })) as {
      structuredContent?: Record<string, unknown>;
    };
    expect(r.structuredContent?.['status']).toBe('declined');
    expect(sc.puts()).toBe(0);
    expect((await sc.writeRows()).map((x) => [x.action, x.outcome])).toEqual([
      ['write.proposed', 'ok'],
      ['write.declined', 'refused'],
    ]);
  });

  it('does not take a client approval when the workspace policy is panel', async () => {
    const sc = await scene();
    const seen: Array<Record<string, unknown>> = [];
    const client = await sc.p.connect(
      sc.s,
      'modern',
      {},
      elicit([{ action: 'accept', content: { approve: true } }], seen),
    );
    const r = (await client.callTool({ name: TOOL, arguments: ORDER })) as {
      structuredContent?: Record<string, unknown>;
    };
    expect(r.structuredContent?.['status']).toBe('approval_required');
    expect(seen).toHaveLength(0);
    expect(sc.puts()).toBe(0);
  });
});

describe('a proposal after the access ended (P9-14)', () => {
  it('is refused with MB_WRITES_OFF and stores nothing', async () => {
    const sc = await scene();
    await sc.p.storage.tokens.revoke(sc.s.tokenId, sc.p.clock.now());
    const approvals = storageWriteApprovals({
      storage: sc.p.storage,
      config: sc.p.deps.config,
      clock: sc.p.clock,
      random: sc.p.deps.random,
      caller: {
        userId: sc.s.userId,
        tokenId: sc.s.tokenId,
        workspaceId: sc.s.workspace.id,
        grantId: sc.s.grantId,
      },
      policy: 'panel',
    });
    const proposal = {
      tool: TOOL,
      connection: 'harbor-lane',
      operation: 'OR24',
      fingerprint: 'a'.repeat(64),
      summary: 'x',
      changes: [],
      confirmations: [],
      notes: [],
      targets: ['ORD-1002-A'],
      request: {},
    };
    await expect(approvals.propose(proposal, { requestId: 'r' } as ToolContext)).rejects.toMatchObject({
      code: 'MB_WRITES_OFF',
    });
    expect(await sc.writeRows()).toEqual([]);
  });
});
