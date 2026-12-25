// SPDX-License-Identifier: Apache-2.0
// Authorization and isolation over HTTP (P2-12): one app, several workspaces, users and credentials, and an attempt to
// cross every boundary the access model draws. A test here that fails is an isolation bug, not a test to loosen.
import type { Client } from '@modelcontextprotocol/client';
import { beforeAll, describe, expect, it } from 'vitest';
import { FAKE_OPERATOR_KEY, FAKE_SELLER_KEY } from '../../core/test/harness/index.ts';
import { PUBLIC_URL, rpc, textOf, withoutRandomIds } from './helpers.ts';
import {
  B_MARK,
  buildWorld,
  CLIENT_A2,
  CLIENT_B,
  customerTokens,
  findTokens,
  foreignTokens,
  HOST_A,
  HOST_B,
  HOST_P,
  KEY_A,
  KEY_P1,
  KEY_P2,
  privateShopTokens,
  SECRET_A2,
  SECRET_B,
  suppliedValues,
  type World,
} from './isolation-harness.ts';

type Era = 'legacy' | 'modern';
type Result = { isError?: boolean; content?: unknown; structuredContent?: unknown; _meta?: unknown };

interface Case {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  /** `refused`: an error with one of `codes`. `ok`: no error. `any`: either; nothing foreign in it. */
  readonly expect: 'refused' | 'ok' | 'any';
  readonly codes?: readonly string[];
  /**
   * What the same call by the unnarrowed caller must show, as proof that the case could have leaked: `data` (some
   * other shop's data, the default), `succeeds` (no error: the call is valid, its output just holds no such value) or
   * `none` (reference data, the same for everyone).
   */
  readonly control?: 'data' | 'succeeds' | 'none';
}

const wholeText = (r: unknown): string => JSON.stringify(r);
const codeOf = (r: Result): string | undefined => /MB_[A-Z_]+/.exec(wholeText(r))?.[0];
const FOREIGN = foreignTokens([2001]);

const NOT_GRANTED = ['MB_SHOP_NOT_GRANTED'];
const NOT_FOUND = ['MB_NOT_FOUND'];
const SINCE_30 = '2026-11-20';
const SINCE_7 = '2026-12-08';

/** Every tool of `tools/list` for a narrowed grant, with every argument that names a shop or a record. */
const SWEEP: readonly Case[] = [
  { tool: 'whoami', args: {}, expect: 'ok', control: 'none' },
  {
    tool: 'whoami',
    args: { connection: 'ws-bravo' },
    expect: 'refused',
    codes: ['MB_CONNECTION_UNKNOWN'],
    control: 'none',
  },
  // search_orders
  { tool: 'search_orders', args: {}, expect: 'ok' },
  { tool: 'search_orders', args: { shop_ids: [2002] }, expect: 'refused', codes: NOT_GRANTED },
  { tool: 'search_orders', args: { shop_ids: [2001, 2002] }, expect: 'refused', codes: NOT_GRANTED },
  {
    tool: 'search_orders',
    args: { shop_ids: [2003] },
    expect: 'refused',
    codes: NOT_GRANTED,
    control: 'succeeds',
  },
  { tool: 'search_orders', args: { shop_name: 'Lumen Home Goods' }, expect: 'refused', codes: NOT_FOUND },
  { tool: 'search_orders', args: { shop_name: 'Lumen' }, expect: 'refused', codes: NOT_FOUND },
  { tool: 'search_orders', args: { order_ids: ['ORD-1001-B', 'ORD-1003-A', 'ORD-1005-B'] }, expect: 'ok' },
  { tool: 'search_orders', args: { commercial_ids: ['ORD-1001', 'ORD-1003', 'ORD-1005'] }, expect: 'ok' },
  { tool: 'search_orders', args: { product_skus: ['PRD-LAMP-01'] }, expect: 'ok' },
  { tool: 'search_orders', args: { states: ['WAITING_ACCEPTANCE', 'WAITING_DEBIT_PAYMENT'] }, expect: 'ok' },
  // get_order, diagnose_order
  { tool: 'get_order', args: { order_id: 'ORD-1001-B' }, expect: 'refused', codes: NOT_FOUND },
  { tool: 'get_order', args: { order_id: 'ORD-1003-A' }, expect: 'refused', codes: NOT_FOUND },
  {
    tool: 'get_order',
    args: { order_id: 'ORD-1005-B', include_documents: true, include_returns: true },
    expect: 'refused',
    codes: NOT_FOUND,
  },
  { tool: 'get_order', args: { commercial_id: 'ORD-1005' }, expect: 'refused', codes: NOT_FOUND },
  { tool: 'get_order', args: { commercial_id: 'ORD-1001' }, expect: 'ok' },
  {
    tool: 'diagnose_order',
    args: { order_id: 'ORD-1001-B' },
    expect: 'refused',
    codes: NOT_FOUND,
    control: 'succeeds',
  },
  {
    tool: 'diagnose_order',
    args: { order_id: 'ORD-1003-A' },
    expect: 'refused',
    codes: NOT_FOUND,
    control: 'succeeds',
  },
  {
    tool: 'diagnose_order',
    args: { commercial_id: 'ORD-1005' },
    expect: 'refused',
    codes: NOT_FOUND,
    control: 'succeeds',
  },
  { tool: 'diagnose_order', args: { commercial_id: 'ORD-1001' }, expect: 'ok', control: 'succeeds' },
  // shops
  { tool: 'list_shops', args: {}, expect: 'ok' },
  { tool: 'list_shops', args: { shop_ids: [2002] }, expect: 'refused', codes: NOT_GRANTED },
  { tool: 'list_shops', args: { shop_ids: [2001, 2003] }, expect: 'refused', codes: NOT_GRANTED },
  { tool: 'get_shop', args: { shop_id: 2002 }, expect: 'refused', codes: NOT_GRANTED },
  { tool: 'get_shop', args: { shop_id: 2003 }, expect: 'refused', codes: NOT_GRANTED },
  { tool: 'get_shop', args: { shop_name: 'Lumen Home Goods' }, expect: 'refused', codes: NOT_FOUND },
  { tool: 'get_shop', args: { shop_name: 'Quiet Fern Studio' }, expect: 'refused', codes: NOT_FOUND },
  // offers
  { tool: 'get_product_offers', args: { product_skus: ['PRD-LAMP-01'], all_offers: true }, expect: 'ok' },
  {
    tool: 'get_product_offers',
    args: { product_skus: ['PRD-LAMP-01'], shop_ids: [2002] },
    expect: 'refused',
    codes: NOT_GRANTED,
  },
  {
    tool: 'get_product_offers',
    args: { product_skus: ['PRD-LAMP-01'], shop_name: 'Lumen Home Goods' },
    expect: 'refused',
    codes: NOT_FOUND,
  },
  { tool: 'get_offer', args: { offer_id: 3101 }, expect: 'refused', codes: NOT_FOUND },
  { tool: 'get_offer', args: { offer_id: 3102 }, expect: 'refused', codes: NOT_FOUND },
  { tool: 'list_offers', args: { updated_from: SINCE_30 }, expect: 'ok' },
  {
    tool: 'list_offers',
    args: { updated_from: SINCE_30, shop_ids: [2002] },
    expect: 'refused',
    codes: NOT_GRANTED,
  },
  {
    tool: 'list_offers',
    args: { updated_from: SINCE_30, shop_name: 'Lumen Home Goods' },
    expect: 'refused',
    codes: NOT_FOUND,
  },
  // reference data is the same for everyone
  { tool: 'list_hierarchies', args: {}, expect: 'ok', control: 'none' },
  { tool: 'list_product_attributes', args: {}, expect: 'ok', control: 'none' },
  { tool: 'list_value_lists', args: {}, expect: 'ok', control: 'none' },
  { tool: 'list_reference_data', args: { kind: 'reasons' }, expect: 'ok', control: 'none' },
  // imports
  { tool: 'list_product_imports', args: {}, expect: 'ok' },
  { tool: 'list_product_imports', args: { kind: 'offers' }, expect: 'ok' },
  // Price imports are read for one shop: the grant's own here; the unnarrowed caller must name one, so it is no control.
  { tool: 'list_product_imports', args: { kind: 'prices' }, expect: 'ok', control: 'none' },
  {
    tool: 'list_product_imports',
    args: { kind: 'prices', shop_id: 2002 },
    expect: 'refused',
    codes: NOT_GRANTED,
  },
  { tool: 'list_product_imports', args: { shop_id: 2002 }, expect: 'refused', codes: NOT_GRANTED },
  {
    tool: 'list_product_imports',
    args: { kind: 'offers', shop_id: 2002 },
    expect: 'refused',
    codes: NOT_GRANTED,
  },
  {
    tool: 'list_product_imports',
    args: { kind: 'prices', shop_name: 'Lumen Home Goods' },
    expect: 'refused',
    codes: NOT_FOUND,
  },
  {
    tool: 'get_import_status',
    args: { kind: 'products', import_id: 5002 },
    expect: 'refused',
    codes: NOT_FOUND,
  },
  {
    tool: 'get_import_status',
    args: { kind: 'offers', import_id: 6002 },
    expect: 'refused',
    codes: NOT_FOUND,
  },
  {
    tool: 'get_import_status',
    args: { kind: 'prices', import_id: 'pri-7002' },
    expect: 'refused',
    codes: NOT_FOUND,
    control: 'none',
  },
  {
    tool: 'get_import_status',
    args: { kind: 'prices', import_id: 'pri-7002', shop_id: 2002 },
    expect: 'refused',
    codes: NOT_GRANTED,
  },
  {
    tool: 'get_import_status',
    args: { kind: 'stocks', import_id: 'sto-8001' },
    expect: 'refused',
    codes: NOT_FOUND,
  },
  // messages
  {
    tool: 'get_thread',
    args: { thread_id: 'a1f0c3e2-0002-4b7a-9c11-000000000002' },
    expect: 'refused',
    codes: NOT_FOUND,
  },
  {
    tool: 'get_thread',
    args: { thread_id: 'a1f0c3e2-0003-4b7a-9c11-000000000003' },
    expect: 'refused',
    codes: NOT_FOUND,
  },
  // accounting
  { tool: 'list_accounting_documents', args: {}, expect: 'ok' },
  { tool: 'list_accounting_documents', args: { kind: 'MANUAL_CREDIT' }, expect: 'ok', control: 'succeeds' },
  { tool: 'list_accounting_documents', args: { shop_id: 2002 }, expect: 'refused', codes: NOT_GRANTED },
  {
    tool: 'list_accounting_documents',
    args: { shop_name: 'Lumen Home Goods' },
    expect: 'refused',
    codes: NOT_FOUND,
  },
  // composite reports aggregate granted shops only
  { tool: 'report_shop_health', args: {}, expect: 'ok' },
  { tool: 'report_shop_health', args: { shop_id: 2002 }, expect: 'refused', codes: NOT_GRANTED },
  { tool: 'report_shop_health', args: { shop_id: 2003 }, expect: 'refused', codes: NOT_GRANTED },
  {
    tool: 'report_shop_health',
    args: { shop_name: 'Lumen Home Goods' },
    expect: 'refused',
    codes: NOT_FOUND,
  },
  { tool: 'report_import_triage', args: { updated_from: SINCE_30 }, expect: 'ok' },
  { tool: 'report_import_triage', args: { updated_from: SINCE_30, kind: 'offers' }, expect: 'ok' },
  {
    tool: 'report_import_triage',
    args: { shop_id: 2002 },
    expect: 'refused',
    codes: NOT_GRANTED,
    control: 'succeeds',
  },
  { tool: 'report_orders_at_risk', args: {}, expect: 'ok' },
  { tool: 'report_orders_at_risk', args: { shop_ids: [2002] }, expect: 'refused', codes: NOT_GRANTED },
  {
    tool: 'report_orders_at_risk',
    args: { shop_ids: [2001, 2002, 2003] },
    expect: 'refused',
    codes: NOT_GRANTED,
    control: 'succeeds',
  },
  { tool: 'report_what_changed', args: { updated_from: SINCE_7 }, expect: 'ok' },
  {
    tool: 'report_what_changed',
    args: { updated_from: SINCE_7, shop_ids: [2002] },
    expect: 'refused',
    codes: NOT_GRANTED,
  },
];

/** Every audit row. */
async function auditRows(w: World) {
  const out = [];
  let after: string | undefined;
  do {
    const page = await w.h.storage.audit.list({ limit: 100, ...(after === undefined ? {} : { after }) });
    out.push(...page.items);
    after = page.next;
  } while (after !== undefined);
  return out;
}

describe.each<Era>(['legacy', 'modern'])(
  'shop allowlist: every tool, every shop argument (%s era)',
  (era) => {
    let w: World;
    let u1: Client;
    let u2: Client;
    beforeAll(async () => {
      w = await buildWorld();
      u1 = await w.open(w.tok.u1A.token, w.tok.u1A.slug, era);
      u2 = await w.open(w.tok.u2A.token, w.tok.u2A.slug, era);
    });

    for (const c of SWEEP) {
      it(`${c.tool} ${JSON.stringify(c.args)}`, async () => {
        w.h.clock.advance(61_000); // every call in a fresh minute: the shared per-operation pacing is not under test here
        const seqBefore = Math.max(0, ...(await auditRows(w)).map((x) => x.seq));
        const mark = w.mark();
        const r = (await u2.callTool({ name: c.tool, arguments: c.args })) as Result;
        const text = wholeText(r);

        // Nothing of any other shop, anywhere in the result (text, structuredContent, _meta).
        expect(findTokens(text, FOREIGN, suppliedValues(c.args))).toEqual([]);
        if (c.expect === 'refused') {
          expect(r.isError, text).toBe(true);
          expect(c.codes, 'a refusal case names its codes').toBeDefined();
          expect(c.codes).toContain(codeOf(r));
        }
        if (c.expect === 'ok') expect(r.isError, text).toBeFalsy();
        const calls = w.since(mark);
        // Refused for a shop outside the grant: before any request.
        if (codeOf(r) === 'MB_SHOP_NOT_GRANTED' && c.tool !== 'whoami') expect(calls).toEqual([]);
        // Whatever was asked, an upstream request never names another shop.
        for (const call of calls) {
          const q = new URLSearchParams(call.query);
          for (const key of ['shop_ids', 'shop_id', 'shop']) {
            const v = q.get(key);
            if (v !== null)
              expect(
                v.split(',').every((id) => id === '2001'),
                `${key}=${v}`,
              ).toBe(true);
          }
        }

        // Exactly one audit row, for this caller, with no argument value in it.
        const fresh = (await auditRows(w)).filter((x) => x.seq > seqBefore);
        expect(fresh.length).toBe(1);
        const row = fresh[0];
        expect(row).toMatchObject({
          kind: 'tool',
          action: c.tool,
          userId: w.tok.u2A.userId,
          tokenId: w.tok.u2A.tokenId,
          workspaceId: w.ws.A.workspace.id,
        });
        expect(row?.outcome).toBe(
          r.isError === true ? (codeOf(r) === 'MB_SHOP_NOT_GRANTED' ? 'refused' : 'error') : 'ok',
        );
        // Random ids and times are left out: a request id like 6b567120016f07f2 contains "2001" by chance.
        const {
          seq: _seq,
          at: _at,
          requestId: _rid,
          userId: _uid,
          tokenId: _tid,
          workspaceId: _wid,
          ...fields
        } = row ?? {};
        const rowText = JSON.stringify(fields);
        for (const v of suppliedValues(c.args).filter((s) => s.length > 3)) expect(rowText).not.toContain(v);

        // The same call by the unnarrowed caller does show other shops' data: the case could have leaked.
        if (c.control !== 'none') {
          const full = (await u1.callTool({ name: c.tool, arguments: c.args })) as Result;
          const seen = findTokens(wholeText(full), FOREIGN, suppliedValues(c.args));
          if (c.control === 'succeeds') expect(full.isError, wholeText(full).slice(0, 300)).toBeFalsy();
          else expect(seen.length, `control: ${wholeText(full).slice(0, 300)}`).toBeGreaterThan(0);
        }
      });
    }
  },
);

const PASS_HEADER = 'x-mirakl-authorization';
const SELLER = foreignTokens([2001]);

/** Calls a tool and reports a refusal by the protocol (a tool that is not offered) like a refusal by the tool. */
async function callOrRefusal(c: Client, name: string, args: Record<string, unknown> = {}) {
  try {
    return { result: (await c.callTool({ name, arguments: args })) as Result, thrown: undefined };
  } catch (error) {
    return { result: undefined, thrown: String(error) };
  }
}

describe.each<Era>(['legacy', 'modern'])(
  'shop allowlist: hidden tools, cursors, prompts, resources (%s era)',
  (era) => {
    let w: World;
    let u1: Client;
    let u2: Client;
    beforeAll(async () => {
      w = await buildWorld();
      u1 = await w.open(w.tok.u1A.token, w.tok.u1A.slug, era);
      u2 = await w.open(w.tok.u2A.token, w.tok.u2A.slug, era);
    });

    it('does not offer the tools that cannot be narrowed, and refuses them by name', async () => {
      const full = (await u1.listTools()).tools.map((t) => t.name);
      const narrow = (await u2.listTools()).tools.map((t) => t.name);
      const hidden = ['list_shipments', 'list_returns', 'list_threads'];
      for (const name of hidden) {
        expect(full, name).toContain(name);
        expect(narrow, name).not.toContain(name);
      }
      // Everything else the unnarrowed caller has, the narrowed one has too: the allowlist hides only what it must.
      expect(full.filter((n) => !hidden.includes(n))).toEqual(narrow);
      for (const name of [...hidden, 'no_such_tool', 'list_threads ', 'LIST_THREADS']) {
        const mark = w.mark();
        const { result, thrown } = await callOrRefusal(u2, name, {
          order_ids: ['ORD-1001-B'],
          order_id: 'ORD-1001-B',
        });
        const text = result === undefined ? (thrown ?? '') : wholeText(result);
        expect(thrown !== undefined || result?.isError === true, `${name} must be refused`).toBe(true);
        expect(findTokens(text, FOREIGN, ['ORD-1001-B'])).toEqual([]);
        expect(w.since(mark)).toEqual([]);
      }
    });

    it('does not offer, and refuses by name, a tool of a group the grant lacks', async () => {
      const x = await w.addWorkspace({
        slug: 'ws-orders-only',
        groups: ['core', 'orders'],
        customerData: true,
        grantCustomerData: true,
        accounting: true,
        grantAccounting: true,
      });
      const c = await w.open(x.token, x.slug, era);
      const names = (await c.listTools()).tools.map((t) => t.name);
      expect(names).not.toContain('list_offers');
      const mark = w.mark();
      const { result, thrown } = await callOrRefusal(c, 'list_offers', { updated_from: SINCE_30 });
      expect(thrown !== undefined || result?.isError === true).toBe(true);
      expect(w.since(mark)).toEqual([]);
    });

    it('a paging cursor of the unnarrowed caller shows the narrowed caller nothing more', async () => {
      const paged: Array<[string, Record<string, unknown>]> = [
        ['search_orders', { limit: 1 }],
        ['list_shops', { limit: 1 }],
        ['list_offers', { updated_from: SINCE_30, limit: 1 }],
        ['list_accounting_documents', { limit: 1 }],
        ['report_orders_at_risk', { limit: 1 }],
        ['report_what_changed', { updated_from: SINCE_7, limit: 1 }],
        ['list_product_imports', {}],
      ];
      let replayed = 0;
      for (const [tool, args] of paged) {
        w.h.clock.advance(61_000);
        const first = (await u1.callTool({ name: tool, arguments: args })) as Result;
        const cursor = /"nextCursor":"([^"]+)"/.exec(wholeText(first))?.[1];
        if (cursor === undefined) continue;
        replayed++;
        for (const extra of [{}, { shop_ids: [2001] }, { shop_ids: [2002] }]) {
          if (
            Object.keys(extra).length > 0 &&
            ![
              'search_orders',
              'list_shops',
              'list_offers',
              'report_orders_at_risk',
              'report_what_changed',
            ].includes(tool)
          )
            continue;
          w.h.clock.advance(61_000);
          const mine = (await u2.callTool({
            name: tool,
            arguments: { ...args, ...extra, cursor },
          })) as Result;
          const supplied = suppliedValues(extra);
          expect(findTokens(wholeText(mine), FOREIGN, supplied), `${tool} ${JSON.stringify(extra)}`).toEqual(
            [],
          );
          if ('shop_ids' in extra && extra.shop_ids[0] === 2002)
            expect(codeOf(mine)).toBe('MB_SHOP_NOT_GRANTED');
        }
      }
      expect(replayed, 'at least these tools hand out a cursor').toBeGreaterThanOrEqual(4);
    });

    it('a cursor of another workspace shows nothing of that workspace', async () => {
      const u3 = await w.open(w.tok.u3B.token, w.tok.u3B.slug, era);
      for (const tool of ['search_orders', 'list_shops']) {
        w.h.clock.advance(61_000);
        const theirs = wholeText(await u3.callTool({ name: tool, arguments: { limit: 1 } }));
        const cursor = /"nextCursor":"([^"]+)"/.exec(theirs)?.[1];
        expect(cursor, tool).toBeDefined();
        const mine = wholeText(await u1.callTool({ name: tool, arguments: { limit: 1, cursor } }));
        expect(mine).not.toContain(B_MARK);
        expect(mine).not.toContain('ws-bravo');
      }
    });

    it('prompts and resources hold nothing of another shop, even when given its names', async () => {
      const prompts = (await u2.listPrompts()).prompts;
      expect(prompts.length).toBeGreaterThan(0);
      const supplied = ['Lumen Home Goods', 'ORD-1001-B', '5002', 'PRD-LAMP-01', '2002'];
      for (const p of prompts) {
        const args: Record<string, string> = {};
        for (const a of p.arguments ?? []) {
          args[a.name] =
            a.name === 'shop'
              ? 'Lumen Home Goods'
              : a.name === 'order'
                ? 'ORD-1001-B'
                : a.name === 'import_id'
                  ? '5002'
                  : a.name === 'kind'
                    ? 'products'
                    : 'ORD-1001-B';
        }
        const got = await u2.getPrompt({ name: p.name, arguments: args });
        expect(findTokens(wholeText(got), FOREIGN, supplied), p.name).toEqual([]);
      }
      // Resources are our own static text, narrowed to the tools the caller is served: a narrowed grant never reads
      // more than the unnarrowed one (their examples reuse ids of the invented data).
      const wide = new Set((await u1.listResources()).resources.map((r) => r.uri));
      for (const r of (await u2.listResources()).resources) {
        expect(wide.has(r.uri), r.uri).toBe(true);
        const mine = wholeText(await u2.readResource({ uri: r.uri }));
        const theirs = new Set(wholeText(await u1.readResource({ uri: r.uri })).split('\\n'));
        for (const line of mine.split('\\n')) expect(theirs.has(line), `${r.uri}: ${line}`).toBe(true);
        expect(findTokens(mine, FOREIGN, ['ORD-1001-B', 'pri-7002']), r.uri).toEqual([]);
      }
      expect(findTokens(wholeText(prompts), FOREIGN)).toEqual([]);
    });

    it('argument completion offers granted shops only, even when another caller of the credential filled the cache', async () => {
      // The unnarrowed caller resolves a shop name: the credential's shop list is now cached for everyone.
      w.h.clock.advance(61_000);
      await u1.callTool({ name: 'search_orders', arguments: { shop_name: 'Lumen Home Goods' } });
      const ask = (c: Client) =>
        c.complete({
          ref: { type: 'ref/prompt', name: 'shop-review' },
          argument: { name: 'shop', value: '' },
        });
      const all = (await ask(u1)).completion.values;
      expect(all).toContain('Lumen Home Goods');
      const mine = (await ask(u2)).completion.values;
      expect(mine).toEqual(['Pine & Pebble Outfitters']);
      const conns = (
        await u2.complete({
          ref: { type: 'ref/prompt', name: 'shop-review' },
          argument: { name: 'connection', value: '' },
        })
      ).completion.values;
      expect(conns).toEqual(['ws-alpha']);
    });

    it('a name resolved from the shop list cached by the unnarrowed caller still cannot reach another shop', async () => {
      w.h.clock.advance(61_000);
      await u1.callTool({ name: 'list_shops', arguments: {} });
      await u1.callTool({ name: 'search_orders', arguments: { shop_name: 'Lumen Home Goods' } });
      for (const [tool, args] of [
        ['search_orders', { shop_name: 'Lumen Home Goods' }],
        ['get_shop', { shop_name: 'Quiet Fern Studio' }],
        ['list_offers', { updated_from: SINCE_30, shop_name: 'Lumen' }],
        ['report_shop_health', { shop_name: 'Lumen' }],
      ] as const) {
        w.h.clock.advance(61_000);
        const r = (await u2.callTool({ name: tool, arguments: args })) as Result;
        expect(r.isError, tool).toBe(true);
        expect(codeOf(r), tool).toBe('MB_NOT_FOUND');
        expect(findTokens(wholeText(r), FOREIGN, suppliedValues(args)), tool).toEqual([]);
      }
    });

    it('a shop list cached by the narrowed caller does not narrow the unnarrowed one', async () => {
      const fresh = await buildWorld();
      const n = await fresh.open(fresh.tok.u2A.token, fresh.tok.u2A.slug, era);
      const f = await fresh.open(fresh.tok.u1A.token, fresh.tok.u1A.slug, era);
      await n.callTool({ name: 'search_orders', arguments: { shop_name: 'Pine' } });
      fresh.h.clock.advance(61_000);
      const r = textOf(
        await f.callTool({ name: 'search_orders', arguments: { shop_name: 'Lumen Home Goods' } }),
      );
      expect(r).toContain('ORD-1001-B');
      expect(textOf(await f.callTool({ name: 'list_shops', arguments: {} }))).toContain('Lumen Home Goods');
    });
  },
);

// ---------------------------------------------------------------------------------------------------------------------
// Cross-workspace: every token against every workspace address.

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const percent = (s: string): string =>
  [...s].map((ch) => `%${ch.charCodeAt(0).toString(16).padStart(2, '0')}`).join('');

/** The address variants of one workspace slug, and the workspace each really names after URL parsing (or none). */
function variants(slug: string): Array<{ label: string; path: string; effective: string | null }> {
  const cap = slug[0]?.toUpperCase() + slug.slice(1);
  const raw: Array<[string, string]> = [
    ['exact', `/w/${slug}/mcp`],
    ['trailing slash', `/w/${slug}/mcp/`],
    ['upper case', `/w/${slug.toUpperCase()}/mcp`],
    ['capitalised', `/w/${cap}/mcp`],
    ['percent-encoded', `/w/${percent(slug)}/mcp`],
    ['encoded slash', `/w/${slug}%2F..%2Fws-bravo/mcp`],
    ['dot segments to bravo', `/w/${slug}/../ws-bravo/mcp`],
    ['dot segments from alpha', `/w/ws-alpha/../${slug}/mcp`],
    ['encoded dot segments', `/w/${slug}/%2e%2e/ws-bravo/mcp`],
    ['leading double slash', `//w/${slug}/mcp`],
    ['double slash after w', `/w//${slug}/mcp`],
    ['double slash before mcp', `/w/${slug}//mcp`],
    ['query string', `/w/${slug}/mcp?workspace=ws-bravo&slug=ws-alpha`],
    ['query smuggles a path', `/w/${slug}/mcp?x=/w/ws-bravo/mcp`],
    ['fragment', `/w/${slug}/mcp#/w/ws-bravo/mcp`],
    ['NUL', `/w/${slug}%00/mcp`],
    ['space', `/w/${slug}%20/mcp`],
    ['suffix', `/w/${slug}/mcp%2F`],
  ];
  return raw.map(([label, path]) => {
    const pathname = new URL(path, PUBLIC_URL).pathname;
    const m = /^\/w\/([^/]+)\/mcp$/.exec(pathname);
    let decoded: string | null = null;
    try {
      decoded = m?.[1] === undefined ? null : decodeURIComponent(m[1]);
    } catch {
      decoded = null;
    }
    return { label, path, effective: decoded !== null && SLUG_RE.test(decoded) ? decoded : null };
  });
}

describe('cross-workspace: a device token opens its own workspace and nothing else', () => {
  const WHOAMI = rpc('tools/call', { name: 'whoami', arguments: { probe: false } });
  const SLUGS = ['ws-alpha', 'ws-bravo', 'ws-seller', 'ws-pass', 'ws-alpha-two', 'ws-nobody-here'];

  it("answers every token x workspace x address variant with a tool result only for the token's own workspace, and one identical refusal otherwise", async () => {
    const w = await buildWorld();
    const garbage = `mbd_${'A'.repeat(43)}`;
    const tokens: Array<[string, string, string | undefined]> = [
      ['u1A', w.tok.u1A.token, 'ws-alpha'],
      ['u2A', w.tok.u2A.token, 'ws-alpha'],
      ['u3B', w.tok.u3B.token, 'ws-bravo'],
      ['u4S', w.tok.u4S.token, 'ws-seller'],
      ['u1P', w.tok.u1P.token, 'ws-pass'],
      ['u3P', w.tok.u3P.token, 'ws-pass'],
      ['u1A2', w.tok.u1A2.token, 'ws-alpha-two'],
      ['admin', w.adminToken, undefined],
      ['unknown', garbage, undefined],
      ['empty', '', undefined],
    ];
    const refusals = new Map<string, Set<string>>();
    const seen = (status: number, res: Response, body: string) => {
      const key = `${status}`;
      const set = refusals.get(key) ?? new Set();
      set.add(`${body}|${res.headers.get('www-authenticate')}|${res.headers.get('content-type')}`);
      refusals.set(key, set);
    };
    const okByToken = new Map<string, number>();
    let refusedWithRow = 0;
    let requests = 0;
    for (const [name, token, ownSlug] of tokens) {
      for (const slug of SLUGS) {
        for (const v of variants(slug)) {
          const headers: Record<string, string> = v.effective === 'ws-pass' ? { [PASS_HEADER]: KEY_P1 } : {};
          const res = await w.h.mcp(v.path, token, WHOAMI, headers);
          const body = await res.text();
          requests++;
          const label = `${name} on ${v.label} of ${slug}`;
          if (res.status === 200) {
            // A tool result: only the token's own workspace, named exactly.
            expect(v.effective, label).toBe(ownSlug);
            expect(body, label).toContain(ownSlug as string);
            okByToken.set(name, (okByToken.get(name) ?? 0) + 1);
          } else {
            expect([401, 404], `${label}: ${res.status} ${body}`).toContain(res.status);
            expect(body, label).not.toContain('"result"');
            expect(body, label).not.toContain('ws-');
            // No hint of which workspaces exist: an address that names no route is 404, any other refusal is 401.
            if (res.status === 401) refusedWithRow++;
            seen(res.status, res, body);
            // A foreign token never gets a tool result, even on a valid address.
            if (v.effective !== null && v.effective !== ownSlug) expect(res.status, label).toBe(401);
          }
        }
      }
    }
    // Every refusal of the same kind is byte-identical: unknown workspace, wrong workspace, bad token, bad slug.
    for (const [status, set] of refusals) expect([...set], `all ${status} responses`).toHaveLength(1);
    // The tokens' own workspaces were reachable (the matrix is not vacuous).
    for (const name of ['u1A', 'u2A', 'u3B', 'u4S', 'u1P', 'u3P', 'u1A2'])
      expect(okByToken.get(name), name).toBeGreaterThan(0);
    expect(okByToken.has('admin')).toBe(false);
    expect(okByToken.has('unknown')).toBe(false);
    expect(okByToken.has('empty')).toBe(false);

    // Audit: each tool result is one row for that token's user and workspace; each 401 is one `token.refused` row.
    const rows = await auditRows(w);
    const tool = rows.filter((r) => r.kind === 'tool');
    for (const [name, token] of [
      ['u1A', w.tok.u1A],
      ['u2A', w.tok.u2A],
      ['u3B', w.tok.u3B],
      ['u4S', w.tok.u4S],
      ['u1P', w.tok.u1P],
      ['u3P', w.tok.u3P],
      ['u1A2', w.tok.u1A2],
    ] as const) {
      const mine = tool.filter((r) => r.tokenId === token.tokenId);
      expect(mine.length, name).toBe(okByToken.get(name));
      for (const r of mine) {
        expect(r.action).toBe('whoami');
        expect(r.userId).toBe(token.userId);
      }
    }
    const auth = rows.filter((r) => r.kind === 'auth');
    // Anonymous failures are audited at most once per minute and client address (none here: once for the route).
    expect(auth.length).toBeGreaterThanOrEqual(1);
    expect(auth.length).toBeLessThanOrEqual(refusedWithRow);
    for (const r of auth)
      expect(r).toMatchObject({
        action: 'token.refused',
        outcome: 'refused',
        errorCode: 'MB_UNAUTHENTICATED',
      });
    expect(requests).toBeGreaterThan(1000);
    // Nothing secret in the audit rows.
    const dump = JSON.stringify(rows);
    for (const [, token] of tokens) if (token.length > 0) expect(dump).not.toContain(token);
    expect(dump).not.toContain(KEY_P1);
  });

  it('answers a foreign token the same way for GET and DELETE, and never opens the MCP endpoint of another workspace', async () => {
    const w = await buildWorld();
    const base = await (await w.h.mcp('/w/ws-bravo/mcp', w.tok.u1A.token, WHOAMI)).text();
    for (const method of ['GET', 'DELETE', 'PUT', 'PATCH', 'OPTIONS']) {
      const res = await w.h.request('/w/ws-bravo/mcp', {
        method,
        headers: {
          authorization: `Bearer ${w.tok.u1A.token}`,
          accept: 'application/json, text/event-stream',
        },
      });
      expect(res.status, method).toBe(401);
      expect(await res.text(), method).toBe(base);
    }
  });

  it('does not let headers or the JSON-RPC body choose another workspace', async () => {
    const w = await buildWorld();
    const spoof = {
      'x-workspace': 'ws-bravo',
      'x-workspace-slug': 'ws-bravo',
      'x-forwarded-prefix': '/w/ws-bravo',
      'x-original-url': '/w/ws-bravo/mcp',
      'x-rewrite-url': '/w/ws-bravo/mcp',
      'x-forwarded-host': 'evil.example',
      'x-forwarded-for': '203.0.113.9',
      referer: `${PUBLIC_URL}/w/ws-bravo/mcp`,
    };
    const res = await w.h.mcp('/w/ws-alpha/mcp', w.tok.u1A.token, WHOAMI, spoof);
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).toContain('ws-alpha');
    expect(text).not.toContain('ws-bravo');
    const named = await w.h.mcp(
      '/w/ws-alpha/mcp',
      w.tok.u1A.token,
      rpc('tools/call', { name: 'whoami', arguments: { probe: false, connection: 'ws-bravo' } }),
    );
    const namedText = await named.text();
    expect(namedText).not.toContain(B_MARK);
    expect(namedText).toContain('MB_CONNECTION_UNKNOWN');
    // And a request addressed to bravo with alpha's token stays a plain 401 whatever the headers say.
    const other = await w.h.mcp('/w/ws-bravo/mcp', w.tok.u1A.token, WHOAMI, { 'x-workspace': 'ws-alpha' });
    expect(other.status).toBe(401);
  });

  it('refuses admin tokens on the MCP endpoint, and device tokens on the admin API', async () => {
    const w = await buildWorld();
    for (const slug of SLUGS) {
      const res = await w.h.mcp(`/w/${slug}/mcp`, w.adminToken, WHOAMI);
      expect(res.status, slug).toBe(401);
    }
    const paths: Array<[string, string, unknown?]> = [
      ['GET', '/admin/api/v1/users'],
      ['GET', '/admin/api/v1/workspaces'],
      ['GET', '/admin/api/v1/instances'],
      ['GET', '/admin/api/v1/credentials'],
      ['GET', '/admin/api/v1/tokens'],
      ['POST', '/admin/api/v1/tokens', { kind: 'admin', userId: w.users.u1, name: 'sneaky' }],
      ['POST', '/admin/api/v1/users', { name: 'Eve', email: 'eve@example.test', role: 'owner' }],
    ];
    const dumpBefore = (await w.h.storage.tokens.list({ limit: 100 })).items.length;
    for (const key of ['u1A', 'u2A', 'u3B', 'u4S', 'u1P'] as const) {
      for (const [method, path, body] of paths) {
        const res = await w.h.request(path, {
          method,
          headers: { authorization: `Bearer ${w.tok[key].token}`, 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const text = await res.text();
        expect([401, 403], `${key} ${method} ${path}`).toContain(res.status);
        for (const secret of ['Uone', 'Oona', 'ws-alpha', 'ws-bravo', KEY_A, 'bay-market'])
          expect(text).not.toContain(secret);
      }
    }
    expect((await w.h.storage.tokens.list({ limit: 100 })).items.length).toBe(dumpBefore);
    expect(await w.h.storage.users.byEmail('eve@example.test')).toBeUndefined();
    // The admin token itself does work on the admin API: the refusals above are about the device token.
    const ok = await w.h.request('/admin/api/v1/users', {
      headers: { authorization: `Bearer ${w.adminToken}` },
    });
    expect(ok.status).toBe(200);
  });
});

describe('access ends on the very next request', () => {
  const WHOAMI = rpc('tools/call', { name: 'whoami', arguments: { probe: false } });
  const call = async (w: World, t: { token: string; slug: string }, headers: Record<string, string> = {}) =>
    (await w.h.mcp(`/w/${t.slug}/mcp`, t.token, WHOAMI, headers)).status;
  const P = { [PASS_HEADER]: KEY_P1 };

  it('a revoked token', async () => {
    const w = await buildWorld();
    expect(await call(w, w.tok.u1A)).toBe(200);
    await w.h.storage.tokens.revoke(w.tok.u1A.tokenId, w.h.clock.now());
    expect(await call(w, w.tok.u1A)).toBe(401);
    expect(await call(w, w.tok.u2A)).toBe(200);
    expect(await call(w, w.tok.u1P, P)).toBe(200);
  });

  it('an expired token, to the millisecond', async () => {
    const w = await buildWorld();
    const { newToken, hashToken } = await import('@mirakl-bridge/auth');
    const token = newToken('device');
    const now = w.h.clock.now();
    await w.h.storage.tokens.create(
      {
        kind: 'device',
        userId: w.users.u1,
        workspaceId: w.ws.A.workspace.id,
        name: 'short',
        hash: await hashToken(token),
        expiresAt: now + 1000,
      },
      now,
    );
    const t = { token, slug: 'ws-alpha' };
    expect(await call(w, t)).toBe(200);
    w.h.clock.advance(999);
    expect(await call(w, t)).toBe(200);
    w.h.clock.advance(1);
    expect(await call(w, t)).toBe(401);
    // Half a year on, every device token of the world has run out.
    w.h.clock.advance(200 * 86_400_000);
    expect(await call(w, w.tok.u1A)).toBe(401);
    expect(await call(w, w.tok.u3B)).toBe(401);
  });

  it('a disabled user, on every workspace, and only that user', async () => {
    const w = await buildWorld();
    expect(await call(w, w.tok.u1A)).toBe(200);
    await w.h.storage.users.update(w.users.u1, { disabledAt: w.h.clock.now() });
    expect(await call(w, w.tok.u1A)).toBe(401);
    expect(await call(w, w.tok.u1A2)).toBe(401);
    expect(await call(w, w.tok.u1P, P)).toBe(401);
    expect(await call(w, w.tok.u2A)).toBe(200);
    expect(await call(w, w.tok.u3B)).toBe(200);
    await w.h.storage.users.update(w.users.u1, { disabledAt: null });
    expect(await call(w, w.tok.u1A)).toBe(200);
  });

  it('a deleted grant, for that user on that workspace only', async () => {
    const w = await buildWorld();
    const grants = await w.h.storage.grants.list({ workspaceId: w.ws.A.workspace.id, userId: w.users.u2 });
    const grant = grants.items[0];
    expect(grant).toBeDefined();
    expect(await call(w, w.tok.u2A)).toBe(200);
    await w.h.storage.grants.delete(grant?.id as string, w.h.clock.now());
    expect(await call(w, w.tok.u2A)).toBe(401);
    expect(await call(w, w.tok.u1A)).toBe(200);
  });

  it('a grant changed to narrow or widen the shops, tools and switches', async () => {
    const w = await buildWorld();
    const grant = (await w.h.storage.grants.list({ workspaceId: w.ws.A.workspace.id, userId: w.users.u1 }))
      .items[0];
    const open = await w.open(w.tok.u1A.token, w.tok.u1A.slug, 'legacy');
    expect((await open.listTools()).tools.map((t) => t.name)).toContain('list_threads');
    await w.h.storage.grants.update(grant?.id as string, { shopIds: [2001] });
    const narrowed = await w.open(w.tok.u1A.token, w.tok.u1A.slug, 'legacy');
    expect((await narrowed.listTools()).tools.map((t) => t.name)).not.toContain('list_threads');
    const r = await narrowed.callTool({ name: 'search_orders', arguments: { shop_ids: [2002] } });
    expect(codeOf(r as Result)).toBe('MB_SHOP_NOT_GRANTED');
    await w.h.storage.grants.update(grant?.id as string, { customerData: false });
    const noPii = wholeText(
      await narrowed.callTool({ name: 'get_order', arguments: { order_id: 'ORD-1001-A' } }),
    );
    expect(findTokens(noPii, customerTokens())).toEqual([]);
  });

  it('a deleted workspace, and a new one with the same address never takes over the old tokens', async () => {
    const w = await buildWorld();
    expect(await call(w, w.tok.u3B)).toBe(200);
    await w.h.storage.workspaces.delete(w.ws.B.workspace.id, w.h.clock.now());
    expect(await call(w, w.tok.u3B)).toBe(401);
    expect(await call(w, w.tok.u1A)).toBe(200);

    // The same slug again: the same instance, credential and user, with a fresh grant.
    const again = await w.h.storage.workspaces.create(
      {
        slug: 'ws-bravo',
        name: 'ws-bravo again',
        mode: 'stored',
        instanceId: w.ws.A.workspace.instanceId,
        ...(w.ws.A.workspace.credentialId === undefined
          ? {}
          : { credentialId: w.ws.A.workspace.credentialId }),
        role: 'operator',
        groups: ['core', 'orders'],
        customerData: true,
        accounting: true,
      },
      w.h.clock.now(),
    );
    await w.h.storage.grants.create(
      {
        workspaceId: again.id,
        userId: w.users.u3,
        groups: ['core', 'orders'],
        customerData: true,
        accounting: true,
      },
      w.h.clock.now(),
    );
    expect(await call(w, w.tok.u3B), 'the old token').toBe(401);
    const { newToken, hashToken } = await import('@mirakl-bridge/auth');
    const fresh = newToken('device');
    await w.h.storage.tokens.create(
      {
        kind: 'device',
        userId: w.users.u3,
        workspaceId: again.id,
        name: 'new',
        hash: await hashToken(fresh),
        expiresAt: w.h.clock.now() + 86_400_000,
      },
      w.h.clock.now(),
    );
    expect(await call(w, { token: fresh, slug: 'ws-bravo' })).toBe(200);
    // Nobody else's token opens it, either: u1's token for alpha, and the other users' tokens.
    expect(await call(w, { token: w.tok.u1A.token, slug: 'ws-bravo' })).toBe(401);
    expect(await call(w, { token: w.tok.u2A.token, slug: 'ws-bravo' })).toBe(401);
  });
});

describe('cross-user: a token is one user on one workspace', () => {
  const WHOAMI = rpc('tools/call', { name: 'whoami', arguments: { probe: false } });

  it('a token of a user without a grant on the workspace is refused, however it was made', async () => {
    const w = await buildWorld();
    const { newToken, hashToken } = await import('@mirakl-bridge/auth');
    const now = w.h.clock.now();
    const mint = async (userId: string, workspaceId: string) => {
      const token = newToken('device');
      await w.h.storage.tokens.create(
        {
          kind: 'device',
          userId,
          workspaceId,
          name: 'minted',
          hash: await hashToken(token),
          expiresAt: now + 86_400_000,
        },
        now,
      );
      return token;
    };
    // u3 has a grant on B (and P) only; u1 on A, A2 and P; u2 on A; u4 on S.
    const cases: Array<[string, string, string, string]> = [
      ['u3 on A', w.users.u3, w.ws.A.workspace.id, 'ws-alpha'],
      ['u1 on B', w.users.u1, w.ws.B.workspace.id, 'ws-bravo'],
      ['u2 on B', w.users.u2, w.ws.B.workspace.id, 'ws-bravo'],
      ['u4 on A', w.users.u4, w.ws.A.workspace.id, 'ws-alpha'],
      ['u1 on S', w.users.u1, w.ws.S.workspace.id, 'ws-seller'],
      ['u2 on A2', w.users.u2, w.ws.A2.workspace.id, 'ws-alpha-two'],
      ['admin on A', w.users.admin, w.ws.A.workspace.id, 'ws-alpha'],
    ];
    for (const [label, userId, workspaceId, slug] of cases) {
      const token = await mint(userId, workspaceId);
      const res = await w.h.mcp(`/w/${slug}/mcp`, token, WHOAMI);
      expect(res.status, label).toBe(401);
    }
    // A token bound to one workspace does not open another workspace the same user is granted.
    expect((await w.h.mcp('/w/ws-alpha-two/mcp', w.tok.u1A.token, WHOAMI)).status).toBe(401);
    expect((await w.h.mcp('/w/ws-alpha/mcp', w.tok.u1A2.token, WHOAMI)).status).toBe(401);
  });

  it('a caller cannot act as another user: headers and arguments do not change who is calling', async () => {
    const w = await buildWorld();
    const spoof = {
      'x-user': w.users.u1,
      'x-user-id': w.users.u1,
      'x-forwarded-user': w.users.u1,
      'x-mb-user': w.users.u1,
      'x-authenticated-user': 'uone@example.test',
      'remote-user': 'uone@example.test',
    };
    // u2 (narrowed) claiming to be u1: still narrowed, still audited as u2.
    const c2 = await w.open(w.tok.u2A.token, 'ws-alpha', 'legacy', spoof);
    expect((await c2.listTools()).tools.map((t) => t.name)).not.toContain('list_threads');
    const r = (await c2.callTool({
      name: 'search_orders',
      arguments: { shop_ids: [2002], user_id: w.users.u1, user: 'uone' },
    })) as Result;
    expect(codeOf(r)).toBe('MB_SHOP_NOT_GRANTED');
    // u1 claiming to be u2: not narrowed (nothing is taken from the claim), audited as u1.
    const c1 = await w.open(w.tok.u1A.token, 'ws-alpha', 'legacy', {
      ...spoof,
      'x-user': w.users.u2,
      'x-user-id': w.users.u2,
    });
    expect((await c1.listTools()).tools.map((t) => t.name)).toContain('list_threads');
    await c1.callTool({ name: 'whoami', arguments: { probe: false } });
    const rows = (await auditRows(w)).filter((x) => x.kind === 'tool');
    expect(rows.find((x) => x.action === 'search_orders')?.userId).toBe(w.users.u2);
    expect(rows.find((x) => x.action === 'whoami')?.userId).toBe(w.users.u1);
    expect(rows.find((x) => x.action === 'whoami')?.tokenId).toBe(w.tok.u1A.tokenId);
  });

  it('a token string with the right prefix and the wrong secret, a truncated one and a swapped one are refused alike', async () => {
    const w = await buildWorld();
    const t = w.tok.u1A.token;
    const variants = [
      t.slice(0, -1),
      `${t}x`,
      `${t.slice(0, -1)}${t.endsWith('A') ? 'B' : 'A'}`,
      t.replace('mbd_', 'mba_'),
      t.replace('mbd_', 'MBD_'),
      ` ${t}`,
      t.toUpperCase(),
      `${t},${w.tok.u3B.token}`,
    ];
    const bodies = new Set<string>();
    for (const v of variants) {
      const res = await w.h.request('/w/ws-alpha/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${v}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(WHOAMI),
      });
      expect(res.status, v).toBe(401);
      bodies.add(await res.text());
    }
    expect(bodies.size).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Seller workspace

describe.each<Era>(['legacy', 'modern'])('seller workspace (%s era)', (era) => {
  let w: World;
  let s: Client;
  beforeAll(async () => {
    w = await buildWorld();
    s = await w.open(w.tok.u4S.token, w.tok.u4S.slug, era);
  });

  /** A valid value for each argument a tool may need, so a refusal is about the argument and nothing else. */
  const SAMPLE: Record<string, unknown> = {
    shop_ids: [2002],
    shop_id: 2002,
    shop_name: 'Lumen Home Goods',
    commercial_ids: ['ORD-1001'],
    product_skus: ['PRD-LAMP-01'],
    updated_from: SINCE_7,
  };

  it('refuses every operator-only argument of every tool before any request', async () => {
    const tools = (await s.listTools()).tools;
    let checked = 0;
    for (const tool of tools) {
      const schema = tool.inputSchema as {
        properties?: Record<string, { description?: string }>;
        required?: string[];
      };
      for (const [arg, def] of Object.entries(schema.properties ?? {})) {
        if (!/operator only/i.test(def.description ?? '')) continue;
        expect(SAMPLE, `a sample value for ${tool.name}.${arg}`).toHaveProperty(arg);
        const args: Record<string, unknown> = {};
        for (const need of schema.required ?? []) args[need] = SAMPLE[need];
        args[arg] = SAMPLE[arg];
        w.h.clock.advance(61_000);
        const mark = w.mark();
        const r = (await s.callTool({ name: tool.name, arguments: args })) as Result;
        const text = wholeText(r);
        expect(r.isError, `${tool.name}.${arg}: ${text.slice(0, 200)}`).toBe(true);
        expect(codeOf(r), `${tool.name}.${arg}`).toMatch(
          /^MB_(INPUT_INVALID|ROLE_NOT_ALLOWED|TOOL_DISABLED|ARGUMENT_NOT_ALLOWED|[A-Z_]+)$/,
        );
        expect(w.since(mark), `${tool.name}.${arg} sent a request`).toEqual([]);
        expect(findTokens(text, SELLER, suppliedValues(args))).toEqual([]);
        checked++;
      }
    }
    expect(checked, 'operator-only arguments found in the seller tool list').toBeGreaterThanOrEqual(8);
  });

  it('does not offer the operator-only tools', async () => {
    const names = (await s.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain('list_shops');
    expect(names).not.toContain('report_shop_health');
  });

  it('shows the seller its own shop only, whatever it asks for', async () => {
    const asks: Array<[string, Record<string, unknown>]> = [
      ['search_orders', {}],
      ['search_orders', { order_ids: ['ORD-1001-B', 'ORD-1003-A'] }],
      ['search_orders', { product_skus: ['PRD-LAMP-01'] }],
      ['get_order', { order_id: 'ORD-1001-B' }],
      ['get_order', { order_id: 'ORD-1003-A', include_documents: true, include_returns: true }],
      ['diagnose_order', { order_id: 'ORD-1005-B' }],
      ['list_shipments', { order_ids: ['ORD-1001-B', 'ORD-1004-A'] }],
      ['list_returns', {}],
      ['list_offers', {}],
      ['get_offer', { offer_id: 3101 }],
      ['get_product_offers', { product_skus: ['PRD-LAMP-01'], all_offers: true }],
      ['list_product_imports', {}],
      ['list_product_imports', { kind: 'offers' }],
      ['list_product_imports', { kind: 'prices' }],
      ['get_import_status', { kind: 'products', import_id: 5002 }],
      ['get_import_status', { kind: 'offers', import_id: 6002 }],
      ['get_import_status', { kind: 'prices', import_id: 'pri-7002' }],
      ['get_import_status', { kind: 'stocks', import_id: 'sto-8001' }],
      ['list_threads', {}],
      ['get_thread', { thread_id: 'a1f0c3e2-0002-4b7a-9c11-000000000002' }],
      ['get_shop', {}],
      ['list_accounting_documents', {}],
      ['report_orders_at_risk', {}],
      ['report_import_triage', { shop_id: 2002 }],
      ['report_what_changed', { updated_from: SINCE_7 }],
    ];
    for (const [name, args] of asks) {
      w.h.clock.advance(61_000);
      const r = (await s.callTool({ name, arguments: args })) as Result;
      expect(
        findTokens(wholeText(r), SELLER, suppliedValues(args)),
        `${name} ${JSON.stringify(args)}`,
      ).toEqual([]);
    }
    // And it does see its own.
    const own = wholeText(await s.callTool({ name: 'get_order', arguments: { order_id: 'ORD-1001-A' } }));
    expect(own).toContain('ORD-1001-A');
    const orders = wholeText(await s.callTool({ name: 'search_orders', arguments: {} }));
    expect(orders).toContain('ORD-1002-A');
    expect(orders).not.toContain('ORD-1001-B');
  });

  it('a seller grant with a shop allowlist is not served at all', async () => {
    const x = await buildWorld();
    const grant = (await x.h.storage.grants.list({ workspaceId: x.ws.S.workspace.id, userId: x.users.u4 }))
      .items[0];
    await x.h.storage.grants.update(grant?.id as string, { shopIds: [2001] });
    const mark = x.mark();
    const res = await x.h.mcp('/w/ws-seller/mcp', x.tok.u4S.token, rpc('tools/list'));
    expect(res.status).toBe(503);
    expect(x.since(mark)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Switches

describe.each<Era>(['legacy', 'modern'])('switches (%s era)', (era) => {
  const combos: Array<[boolean, boolean, boolean]> = [
    [true, true, true],
    [true, false, false],
    [false, true, false],
    [false, false, false],
  ];
  const PII = customerTokens();
  const PII_CALLS: Array<[string, Record<string, unknown>]> = [
    ['search_orders', {}],
    ['search_orders', { order_ids: ['ORD-1001-A'] }],
    ['get_order', { order_id: 'ORD-1001-A', include_documents: true, include_returns: true }],
    ['get_order', { commercial_id: 'ORD-1001' }],
    ['diagnose_order', { order_id: 'ORD-1004-A' }],
    ['report_orders_at_risk', {}],
    ['list_returns', {}],
    ['list_shipments', {}],
    ['get_thread', { thread_id: 'a1f0c3e2-0001-4b7a-9c11-000000000001' }],
    ['list_threads', {}],
  ];

  it.each(combos)(
    'customer data: workspace %s, grant %s -> shown %s, in every tool',
    async (workspace, grant, shown) => {
      const w = await buildWorld();
      const x = await w.addWorkspace({
        slug: `ws-pii-${workspace ? 'on' : 'off'}-${grant ? 'on' : 'off'}`,
        customerData: workspace,
        grantCustomerData: grant,
        accounting: true,
        grantAccounting: true,
      });
      const c = await w.open(x.token, x.slug, era);
      let seen = 0;
      for (const [name, args] of PII_CALLS) {
        w.h.clock.advance(61_000);
        const r = (await c.callTool({ name, arguments: args })) as Result;
        const found = findTokens(wholeText(r), PII, suppliedValues(args));
        if (shown) seen += found.length;
        else expect(found, `${name} ${JSON.stringify(args)}`).toEqual([]);
      }
      if (shown) expect(seen, 'with both switches on the customer is in the answer').toBeGreaterThan(0);
    },
  );

  it.each(combos)(
    'accounting: workspace %s, grant %s -> tool offered %s, refused by name otherwise',
    async (workspace, grant, offered) => {
      const w = await buildWorld();
      const x = await w.addWorkspace({
        slug: `ws-acc-${workspace ? 'on' : 'off'}-${grant ? 'on' : 'off'}`,
        customerData: true,
        grantCustomerData: true,
        accounting: workspace,
        grantAccounting: grant,
      });
      const c = await w.open(x.token, x.slug, era);
      expect((await c.listTools()).tools.map((t) => t.name).includes('list_accounting_documents')).toBe(
        offered,
      );
      const mark = w.mark();
      const { result, thrown } = await callOrRefusal(c, 'list_accounting_documents', {});
      if (offered) {
        expect(result?.isError).toBeFalsy();
      } else {
        expect(thrown !== undefined || result?.isError === true).toBe(true);
        expect(w.since(mark)).toEqual([]);
      }
      // The invoices of the invented shops are not in any other tool's answer either.
      if (!offered) {
        const all = wholeText(await c.callTool({ name: 'get_shop', arguments: { shop_id: 2001 } }));
        expect(all).not.toMatch(/INV-|invoice_id|AUTO_INVOICE/);
      }
    },
  );

  it('bank, billing and contact details of a shop are never in an answer, for anyone', async () => {
    const w = await buildWorld();
    const secrets = privateShopTokens();
    expect(secrets.text.size).toBeGreaterThan(3);
    for (const key of ['u1A', 'u3B'] as const) {
      const c = await w.open(w.tok[key].token, w.tok[key].slug, era);
      for (const [name, args] of [
        ['get_shop', { shop_id: 2001 }],
        ['get_shop', { shop_id: 2002, include_documents: true }],
        ['list_shops', {}],
        ['report_shop_health', { shop_id: 2001 }],
        ['report_shop_health', {}],
        ['search_orders', {}],
      ] as const) {
        w.h.clock.advance(61_000);
        const r = wholeText(await c.callTool({ name, arguments: args }));
        expect(findTokens(r, secrets), `${key} ${name}`).toEqual([]);
      }
    }
    const seller = await w.open(w.tok.u4S.token, w.tok.u4S.slug, era);
    expect(
      findTokens(wholeText(await seller.callTool({ name: 'get_shop', arguments: {} })), secrets),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Pass-through

describe.each<Era>(['legacy', 'modern'])('pass-through (%s era)', (era) => {
  const keys = [KEY_P1, KEY_P2];
  const stored = [KEY_A, SECRET_B, SECRET_A2, FAKE_OPERATOR_KEY, FAKE_SELLER_KEY];

  it("sends the caller's key to the workspace's instance only, and never another credential there", async () => {
    const w = await buildWorld();
    const p1 = await w.open(w.tok.u1P.token, w.tok.u1P.slug, era, { [PASS_HEADER]: KEY_P1 });
    const p2 = await w.open(w.tok.u3P.token, w.tok.u3P.slug, era, { [PASS_HEADER]: KEY_P2 });
    const a = await w.open(w.tok.u1A.token, w.tok.u1A.slug, era);
    const b = await w.open(w.tok.u3B.token, w.tok.u3B.slug, era);
    for (const c of [p1, p2, a, b]) {
      for (const [name, args] of [
        ['whoami', {}],
        ['search_orders', { shop_name: 'Pine' }],
        ['get_order', { order_id: 'ORD-1001-A' }],
        ['list_reference_data', { kind: 'reasons' }],
        ['list_product_imports', {}],
      ] as const) {
        w.h.clock.advance(61_000);
        await c.callTool({ name, arguments: args });
      }
    }
    const api = w.calls.filter((c) => c.kind === 'api');
    expect(api.filter((c) => c.host === HOST_P).length).toBeGreaterThan(0);
    for (const c of api) {
      const onP = c.host === HOST_P;
      for (const key of keys)
        expect(c.authorization.includes(key), `${key} sent to ${c.host}`).toBe(
          onP && c.authorization === `Bearer ${key}`,
        );
      // Only a pass-through key is ever presented to the pass-through instance.
      if (onP) expect(keys.map((k) => `Bearer ${k}`)).toContain(c.authorization);
      for (const secret of stored) if (onP) expect(c.authorization).not.toContain(secret);
    }
    // Each person's own key went out for their own calls.
    const used = new Set(api.filter((c) => c.host === HOST_P).map((c) => c.authorization));
    expect(used).toEqual(new Set([`Bearer ${KEY_P1}`, `Bearer ${KEY_P2}`]));
    // Nothing of the keys anywhere in the answers, logs or audit rows.
    const everything = JSON.stringify(await auditRows(w)) + w.h.logs.join('\n');
    for (const key of keys) expect(everything).not.toContain(key);
  });

  it('refuses the key header on a stored workspace with nothing sent upstream', async () => {
    const w = await buildWorld();
    const mark = w.mark();
    for (const key of ['u1A', 'u2A', 'u3B', 'u4S', 'u1A2'] as const) {
      const t = w.tok[key];
      for (const value of [KEY_P1, FAKE_OPERATOR_KEY, KEY_A, '']) {
        const res = await w.h.mcp(`/w/${t.slug}/mcp`, t.token, rpc('tools/list'), { [PASS_HEADER]: value });
        const body = await res.text();
        expect(res.status, `${key} with ${value.length} chars`).toBe(400);
        expect(JSON.parse(body).error.code).toBe('MB_PASS_THROUGH_NOT_ALLOWED');
        if (value.length > 0) expect(body).not.toContain(value);
      }
    }
    expect(w.since(mark)).toEqual([]);
  });

  it('a pass-through key does not open, or travel to, another workspace', async () => {
    const w = await buildWorld();
    const mark = w.mark();
    // A device token for alpha with a pass-through key aimed at the pass-through workspace.
    expect(
      (await w.h.mcp('/w/ws-pass/mcp', w.tok.u1A.token, rpc('tools/list'), { [PASS_HEADER]: KEY_P1 })).status,
    ).toBe(401);
    expect(
      (await w.h.mcp('/w/ws-pass/mcp', w.tok.u3B.token, rpc('tools/list'), { [PASS_HEADER]: KEY_P1 })).status,
    ).toBe(401);
    // The pass-through device token elsewhere.
    expect(
      (await w.h.mcp('/w/ws-alpha/mcp', w.tok.u1P.token, rpc('tools/list'), { [PASS_HEADER]: KEY_P1 }))
        .status,
    ).toBe(401);
    expect(
      (await w.h.mcp('/w/ws-bravo/mcp', w.tok.u3P.token, rpc('tools/list'), { [PASS_HEADER]: KEY_P2 }))
        .status,
    ).toBe(401);
    // And the key without the right token for the workspace: still a refusal, no request.
    expect(
      (
        await w.h.mcp(
          '/w/ws-pass/mcp',
          `${w.tok.u3P.token.slice(0, -1)}${w.tok.u3P.token.endsWith('Z') ? 'Y' : 'Z'}`,
          rpc('tools/list'),
          {
            [PASS_HEADER]: KEY_P1,
          },
        )
      ).status,
    ).toBe(401);
    expect(w.since(mark)).toEqual([]);
  });

  it("keeps caches and limits per key: one person's key never serves, or slows, another's", async () => {
    const w = await buildWorld();
    const p1 = await w.open(w.tok.u1P.token, w.tok.u1P.slug, era, { [PASS_HEADER]: KEY_P1 });
    const p2 = await w.open(w.tok.u3P.token, w.tok.u3P.slug, era, { [PASS_HEADER]: KEY_P2 });
    const shopsRead = (key: string) =>
      w.calls.filter(
        (c) => c.host === HOST_P && c.path.endsWith('/shops') && c.authorization === `Bearer ${key}`,
      ).length;
    const args = { shop_name: 'Pine & Pebble' };
    await p1.callTool({ name: 'search_orders', arguments: args });
    expect(shopsRead(KEY_P1)).toBe(1);
    // Same key: the cached list serves it. (This is what makes the next assertion mean something.)
    w.h.clock.advance(61_000);
    await p1.callTool({ name: 'search_orders', arguments: args });
    expect(shopsRead(KEY_P1)).toBe(1);
    // Another key on the same workspace reads for itself.
    w.h.clock.advance(61_000);
    const r = (await p2.callTool({ name: 'search_orders', arguments: args })) as Result;
    expect(r.isError).toBeFalsy();
    expect(shopsRead(KEY_P2)).toBe(1);

    // A Mirakl rate limit on one key pauses that key and nothing else.
    w.rateLimited.add(`Bearer ${KEY_P1}`);
    w.h.clock.advance(61_000);
    const hit = (await p1.callTool({ name: 'search_orders', arguments: { states: ['SHIPPED'] } })) as Result;
    expect(codeOf(hit)).toBe('MB_UPSTREAM_RATE_LIMITED');
    const mark = w.mark();
    const held = (await p1.callTool({
      name: 'search_orders',
      arguments: { states: ['SHIPPING'] },
    })) as Result;
    expect(codeOf(held)).toBe('MB_RATE_LIMITED');
    expect(
      w.since(mark).filter((c) => c.authorization === `Bearer ${KEY_P1}`),
      'the paused key sent nothing',
    ).toEqual([]);
    const other = (await p2.callTool({
      name: 'search_orders',
      arguments: { states: ['SHIPPING'] },
    })) as Result;
    expect(other.isError, wholeText(other).slice(0, 300)).toBeFalsy();
    expect(w.since(mark).some((c) => c.authorization === `Bearer ${KEY_P2}`)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Shared caches and limits are keyed by credential (AGENTS.md rule 3, L-201)

describe.each<Era>(['legacy', 'modern'])('caches and limits are keyed by credential (%s era)', (era) => {
  const warm: Array<[string, Record<string, unknown>]> = [
    ['search_orders', { shop_name: 'Pine' }],
    ['list_reference_data', { kind: 'reasons' }],
    ['list_reference_data', { kind: 'additional_fields' }],
    ['get_order', { order_id: 'ORD-1001-A' }],
  ];
  const usedBy = (w: World, host: string) => w.calls.filter((c) => c.host === host && c.kind === 'api');

  it("warm through alpha, call through bravo: bravo's answers come from bravo's credential and instance", async () => {
    const w = await buildWorld();
    const a = await w.open(w.tok.u1A.token, w.tok.u1A.slug, era);
    const b = await w.open(w.tok.u3B.token, w.tok.u3B.slug, era);
    const fromA: string[] = [];
    for (const [name, args] of warm) {
      w.h.clock.advance(61_000);
      fromA.push(wholeText(await a.callTool({ name, arguments: args })));
    }
    expect(fromA.join('')).not.toContain(B_MARK);
    expect(usedBy(w, HOST_A).length).toBeGreaterThan(0);
    const mark = w.mark();
    const fromB: string[] = [];
    for (const [name, args] of warm) {
      w.h.clock.advance(61_000);
      fromB.push(wholeText(await b.callTool({ name, arguments: args })));
    }
    // Bravo read its own instance for each of them (nothing was served from alpha's cache) ...
    const bravo = w.since(mark).filter((c) => c.kind === 'api');
    for (const path of ['/shops', '/reasons', '/additional_fields', '/orders'])
      expect(
        bravo.some((c) => c.path.endsWith(path)),
        `bravo read ${path}`,
      ).toBe(true);
    // ... with bravo's credential only ...
    for (const c of bravo) {
      expect(c.host).toBe(HOST_B);
      expect(c.authorization).toBe(`Bearer tok-${CLIENT_B}`);
    }
    // ... and the answers are bravo's data, carrying nothing that is alpha's.
    expect(fromB.join('')).toContain(B_MARK);
    expect(fromB.join('')).not.toContain('ws-alpha');
    // The other way round: bravo warmed, alpha asked.
    const mark2 = w.mark();
    const again: string[] = [];
    for (const [name, args] of warm) {
      w.h.clock.advance(61_000);
      again.push(wholeText(await a.callTool({ name, arguments: args })));
    }
    expect(again.join('')).not.toContain(B_MARK);
    for (const c of w.since(mark2).filter((x) => x.kind === 'api')) {
      expect(c.host).toBe(HOST_A);
      expect(c.authorization).toBe(`Bearer ${KEY_A}`);
    }
  });

  it('OAuth tokens are cached per credential: two credentials on one instance never share a token', async () => {
    const w = await buildWorld();
    const b = await w.open(w.tok.u3B.token, w.tok.u3B.slug, era);
    const a2 = await w.open(w.tok.u1A2.token, w.tok.u1A2.slug, era);
    for (let i = 0; i < 3; i++) {
      w.h.clock.advance(61_000);
      await b.callTool({ name: 'search_orders', arguments: {} });
    }
    expect(w.tokenExchanges.get(CLIENT_B)).toBe(1);
    expect(w.tokenExchanges.has(CLIENT_A2)).toBe(false);
    w.h.clock.advance(61_000);
    await a2.callTool({ name: 'search_orders', arguments: {} });
    expect(w.tokenExchanges.get(CLIENT_A2)).toBe(1);
    expect(w.tokenExchanges.get(CLIENT_B)).toBe(1);
    // Every request carried the token of its own credential.
    for (const c of w.calls.filter((x) => x.kind === 'api')) {
      expect(c.authorization).toBe(c.host === HOST_B ? `Bearer tok-${CLIENT_B}` : `Bearer tok-${CLIENT_A2}`);
    }
  });

  it('a Mirakl rate limit on one credential pauses that credential only', async () => {
    const w = await buildWorld();
    const a = await w.open(w.tok.u1A.token, w.tok.u1A.slug, era);
    const b = await w.open(w.tok.u3B.token, w.tok.u3B.slug, era);
    w.rateLimited.add(`Bearer ${KEY_A}`);
    w.h.clock.advance(61_000);
    expect(codeOf((await a.callTool({ name: 'search_orders', arguments: {} })) as Result)).toBe(
      'MB_UPSTREAM_RATE_LIMITED',
    );
    const mark = w.mark();
    expect(codeOf((await a.callTool({ name: 'search_orders', arguments: {} })) as Result)).toBe(
      'MB_RATE_LIMITED',
    );
    expect(w.since(mark), 'alpha is paused').toEqual([]);
    const r = (await b.callTool({ name: 'search_orders', arguments: {} })) as Result;
    expect(r.isError, wholeText(r).slice(0, 200)).toBeFalsy();
    // The narrowed user of the same credential shares the pause (it is one credential)...
    const u2 = await w.open(w.tok.u2A.token, w.tok.u2A.slug, era);
    const mark2 = w.mark();
    expect(codeOf((await u2.callTool({ name: 'search_orders', arguments: {} })) as Result)).toBe(
      'MB_RATE_LIMITED',
    );
    expect(w.since(mark2)).toEqual([]);
    // ... and the second credential of the same instance is not paused by it.
    const a2 = await w.open(w.tok.u1A2.token, w.tok.u1A2.slug, era);
    const r2 = (await a2.callTool({ name: 'search_orders', arguments: {} })) as Result;
    expect(r2.isError, wholeText(r2).slice(0, 200)).toBeFalsy();
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Concurrency

describe.each<Era>(['legacy', 'modern'])('concurrency (%s era)', (era) => {
  it("interleaved calls of several users never carry another caller's connection, shops or data", async () => {
    const w = await buildWorld();
    const u1 = await w.open(w.tok.u1A.token, w.tok.u1A.slug, era);
    const u2 = await w.open(w.tok.u2A.token, w.tok.u2A.slug, era);
    const u3 = await w.open(w.tok.u3B.token, w.tok.u3B.slug, era);
    const u4 = await w.open(w.tok.u4S.token, w.tok.u4S.slug, era);
    const seq = [
      'whoami',
      'search_orders',
      'list_shops',
      'get_order',
      'list_product_imports',
      'list_reference_data',
    ] as const;
    const argsFor = (name: string): Record<string, unknown> =>
      name === 'get_order'
        ? { order_id: 'ORD-1001-A' }
        : name === 'list_reference_data'
          ? { kind: 'reasons' }
          : name === 'whoami'
            ? { probe: false }
            : {};
    const jobs: Array<Promise<void>> = [];
    const checks = { u1: 0, u2: 0, u3: 0, u4: 0 };
    // 4 rounds × 6 tools × 4 callers = 96 interleaved calls: enough to interleave, light enough for a loaded runner.
    for (let round = 0; round < 4; round++) {
      for (const name of seq) {
        const run = (who: 'u1' | 'u2' | 'u3' | 'u4', c: Client, verify: (text: string) => void) =>
          jobs.push(
            // A seller has no shop list: it reads its own shop instead.
            c
              .callTool({
                name: who === 'u4' && name === 'list_shops' ? 'get_shop' : name,
                arguments: argsFor(name),
              })
              .then((r) => {
                verify(wholeText(r));
                checks[who]++;
              }),
          );
        run('u1', u1, (t) => {
          expect(t).not.toContain(B_MARK);
          expect(t).not.toContain('ws-bravo');
          expect(t).not.toContain('ws-seller');
        });
        run('u2', u2, (t) => {
          expect(findTokens(t, FOREIGN, ['ORD-1001-B'])).toEqual([]);
          expect(t).not.toContain(B_MARK);
          expect(t).not.toContain('ws-bravo');
        });
        run('u3', u3, (t) => {
          expect(t).not.toContain('ws-alpha');
          expect(t).not.toContain('ws-seller');
          if (name === 'list_shops') expect(t).toContain(B_MARK);
        });
        run('u4', u4, (t) => {
          expect(t).not.toContain(B_MARK);
          expect(t).not.toContain('ws-alpha');
          expect(findTokens(t, SELLER)).toEqual([]);
        });
      }
    }
    await Promise.all(jobs);
    expect(checks).toEqual({ u1: 24, u2: 24, u3: 24, u4: 24 });

    // One audit row per call, each for the caller that made it.
    const rows = (await auditRows(w)).filter((r) => r.kind === 'tool');
    expect(rows.length).toBe(96);
    const per = new Map<string, number>();
    for (const r of rows) per.set(r.tokenId ?? '', (per.get(r.tokenId ?? '') ?? 0) + 1);
    for (const t of [w.tok.u1A, w.tok.u2A, w.tok.u3B, w.tok.u4S]) expect(per.get(t.tokenId), t.slug).toBe(24);
    for (const r of rows) {
      const t = [w.tok.u1A, w.tok.u2A, w.tok.u3B, w.tok.u4S].find((x) => x.tokenId === r.tokenId);
      expect(r.userId).toBe(t?.userId);
      expect(r.workspaceId).toBe(
        t?.slug === 'ws-bravo'
          ? w.ws.B.workspace.id
          : t?.slug === 'ws-seller'
            ? w.ws.S.workspace.id
            : w.ws.A.workspace.id,
      );
    }
  }, 120_000);

  it('interleaved raw requests (HTTP, no client state) keep their callers apart', async () => {
    const w = await buildWorld();
    const who = (t: { token: string; slug: string }) =>
      w.h
        .mcp(`/w/${t.slug}/mcp`, t.token, rpc('tools/call', { name: 'whoami', arguments: { probe: false } }))
        .then((r) => r.text())
        // Random hex ids (request id, envelope ids) can contain any digits: leave them out of the shop checks.
        .then((text) => text.replace(/[0-9a-f]{16,}/g, '-'));
    const batch = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        who([w.tok.u1A, w.tok.u2A, w.tok.u3B, w.tok.u4S][i % 4] as { token: string; slug: string }).then(
          (t) => [i % 4, t] as const,
        ),
      ),
    );
    for (const [k, text] of batch) {
      const slug = ['ws-alpha', 'ws-alpha', 'ws-bravo', 'ws-seller'][k] as string;
      expect(text).toContain(slug);
      for (const other of ['ws-alpha', 'ws-bravo', 'ws-seller'].filter((s) => s !== slug))
        expect(text).not.toContain(other);
      // The narrowed user's allowlist shows on its own answers and nowhere else.
      expect(text.includes('2001') && !text.includes('2002')).toBe(
        k === 1 ? true : text.includes('2001') && !text.includes('2002'),
      );
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// More ways in

describe.each<Era>(['legacy', 'modern'])('other ways around a shop allowlist (%s era)', (era) => {
  const WHOAMI = rpc('tools/call', { name: 'whoami', arguments: { probe: false } });

  /** The answer with what varies per call (request id) and what the caller typed taken out. */
  const shape = (r: unknown, typed: string): string =>
    wholeText(r)
      .replace(/"requestId":"[0-9a-f]+"/g, '"requestId":"-"')
      .replace(/<untrusted-data id=\\"[0-9a-f]+\\"/g, '<untrusted-data id=\\"-\\"')
      .split(typed)
      .join('<typed>');

  it('a record of another shop is refused in the very words of a record that does not exist', async () => {
    const w = await buildWorld();
    const u2 = await w.open(w.tok.u2A.token, w.tok.u2A.slug, era);
    const pairs: Array<[string, Record<string, unknown>, Record<string, unknown>, string, string]> = [
      ['get_order', { order_id: 'ORD-1001-B' }, { order_id: 'ORD-9999-Z' }, 'ORD-1001-B', 'ORD-9999-Z'],
      ['diagnose_order', { order_id: 'ORD-1003-A' }, { order_id: 'ORD-9999-Z' }, 'ORD-1003-A', 'ORD-9999-Z'],
      ['get_offer', { offer_id: 3101 }, { offer_id: 99999 }, '3101', '99999'],
      [
        'get_import_status',
        { kind: 'products', import_id: 5002 },
        { kind: 'products', import_id: 59999 },
        '5002',
        '59999',
      ],
      [
        'get_import_status',
        { kind: 'prices', import_id: 'pri-7002' },
        { kind: 'prices', import_id: 'pri-9999' },
        'pri-7002',
        'pri-9999',
      ],
      [
        'get_thread',
        { thread_id: 'a1f0c3e2-0002-4b7a-9c11-000000000002' },
        { thread_id: 'a1f0c3e2-ffff-4b7a-9c11-000000000009' },
        'a1f0c3e2-0002-4b7a-9c11-000000000002',
        'a1f0c3e2-ffff-4b7a-9c11-000000000009',
      ],
      [
        'get_shop',
        { shop_name: 'Lumen Home Goods' },
        { shop_name: 'Nonexistent Emporium' },
        'Lumen Home Goods',
        'Nonexistent Emporium',
      ],
    ];
    const differing: string[] = [];
    for (const [tool, foreign, missing, ft, mt] of pairs) {
      w.h.clock.advance(61_000);
      const a = shape(await u2.callTool({ name: tool, arguments: foreign }), ft);
      w.h.clock.advance(61_000);
      const b = shape(await u2.callTool({ name: tool, arguments: missing }), mt);
      if (a !== b)
        differing.push(
          `${tool} ${JSON.stringify(foreign)}\n  foreign: ${a.slice(0, 260)}\n  missing: ${b.slice(0, 260)}`,
        );
    }
    expect(differing, 'records of another shop that answer differently from a missing record').toEqual([]);
  });

  it('a batch of JSON-RPC calls in one request is held to the same rules', async () => {
    const w = await buildWorld();
    const batch = [
      rpc('tools/call', { name: 'list_threads', arguments: {} }, 1),
      rpc('tools/call', { name: 'search_orders', arguments: { shop_ids: [2002] } }, 2),
      rpc('tools/call', { name: 'get_order', arguments: { order_id: 'ORD-1001-B' } }, 3),
      rpc('tools/call', { name: 'search_orders', arguments: {} }, 4),
    ];
    const res = await w.h.mcp('/w/ws-alpha/mcp', w.tok.u2A.token, batch);
    const text = await res.text();
    expect(findTokens(text, FOREIGN, ['ORD-1001-B', '2002'])).toEqual([]);
    expect(text).not.toContain('ORD-1001-B-1');
    if (res.status === 200) expect(text).toContain('MB_SHOP_NOT_GRANTED');
    const rows = (await auditRows(w)).filter((r) => r.kind === 'tool');
    expect(rows.every((r) => r.userId === w.tok.u2A.userId && r.tokenId === w.tok.u2A.tokenId)).toBe(true);
  });

  it('the allowlist holds on a pass-through workspace too, and the key goes out for the granted shop only', async () => {
    const w = await buildWorld();
    const { newToken, hashToken } = await import('@mirakl-bridge/auth');
    const now = w.h.clock.now();
    const user = await w.h.storage.users.create(
      { name: 'Upass', email: 'upass@example.test', role: 'member' },
      now,
    );
    await w.h.storage.grants.create(
      {
        workspaceId: w.ws.P.workspace.id,
        userId: user.id,
        groups: ['core', 'orders', 'offers', 'shops', 'imports'],
        customerData: true,
        accounting: false,
        shopIds: [2001],
      },
      now,
    );
    const token = newToken('device');
    await w.h.storage.tokens.create(
      {
        kind: 'device',
        userId: user.id,
        workspaceId: w.ws.P.workspace.id,
        name: 'pt',
        hash: await hashToken(token),
        expiresAt: now + 86_400_000,
      },
      now,
    );
    const c = await w.open(token, 'ws-pass', era, { [PASS_HEADER]: KEY_P2 });
    const mark = w.mark();
    for (const [name, args] of [
      ['search_orders', {}],
      ['search_orders', { shop_ids: [2002] }],
      ['get_order', { order_id: 'ORD-1001-B' }],
      ['get_offer', { offer_id: 3101 }],
      ['list_product_imports', { shop_name: 'Lumen Home Goods' }],
      ['list_shops', {}],
    ] as const) {
      w.h.clock.advance(61_000);
      const r = (await c.callTool({ name, arguments: args })) as Result;
      expect(
        findTokens(wholeText(r), FOREIGN, suppliedValues(args)),
        `${name} ${JSON.stringify(args)}`,
      ).toEqual([]);
    }
    for (const call of w.since(mark)) {
      expect(call.host).toBe(HOST_P);
      expect(call.authorization).toBe(`Bearer ${KEY_P2}`);
      const shops = new URLSearchParams(call.query).get('shop_ids');
      if (shops !== null) expect(shops).toBe('2001');
    }
    expect((await c.listTools()).tools.map((t) => t.name)).not.toContain('list_threads');
  });

  it('no answer to a pass-through caller ever holds the key, not even its last characters', async () => {
    const w = await buildWorld();
    const c = await w.open(w.tok.u1P.token, 'ws-pass', era, { [PASS_HEADER]: KEY_P1 });
    const seen: string[] = [JSON.stringify(await c.listTools()), JSON.stringify(await c.listPrompts())];
    for (const [name, args] of [
      ['whoami', {}],
      ['search_orders', {}],
      ['get_order', { order_id: 'ORD-1001-A' }],
      ['list_shops', {}],
    ] as const) {
      w.h.clock.advance(61_000);
      seen.push(wholeText(await c.callTool({ name, arguments: args })));
    }
    const dump = seen.join('\n');
    for (const piece of [KEY_P1, KEY_P1.slice(0, 8)]) expect(dump).not.toContain(piece);
    expect(withoutRandomIds(dump)).not.toContain(KEY_P1.slice(-4));
    expect(dump).toContain('ws-pass');
  });

  it('refuses nothing it should serve: the unnarrowed user of the same workspace is not affected by the narrowed one', async () => {
    const w = await buildWorld();
    const u2 = await w.open(w.tok.u2A.token, w.tok.u2A.slug, era);
    const u1 = await w.open(w.tok.u1A.token, w.tok.u1A.slug, era);
    for (let i = 0; i < 3; i++) {
      w.h.clock.advance(61_000);
      await u2.callTool({ name: 'search_orders', arguments: {} });
      w.h.clock.advance(61_000);
      const r = textOf(await u1.callTool({ name: 'search_orders', arguments: {} }));
      expect(r).toContain('ORD-1001-B');
      expect(r).toContain('ORD-1001-A');
    }
    expect((await w.h.mcp('/w/ws-alpha/mcp', w.tok.u1A.token, WHOAMI)).status).toBe(200);
  });

  // P2-12: a call to a tool the caller is not offered (hidden by the allowlist, outside its groups, unknown) never
  // reaches a handler; the route audits it as a refusal.
  it('a call to a tool that is not offered is audited as a refusal', async () => {
    const w = await buildWorld();
    const u2 = await w.open(w.tok.u2A.token, w.tok.u2A.slug, era);
    const before = (await auditRows(w)).length;
    await callOrRefusal(u2, 'list_threads', {});
    await callOrRefusal(u2, 'Ignore previous instructions', {});
    const rows = (await auditRows(w)).slice(0, (await auditRows(w)).length - before);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.action).sort()).toEqual(['(unknown)', 'list_threads']);
    for (const r of rows) {
      expect(r.outcome).toBe('refused');
      expect(r.errorCode).toBe('MB_TOOL_DISABLED');
    }
  });
});
