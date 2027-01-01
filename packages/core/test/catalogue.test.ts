// SPDX-License-Identifier: Apache-2.0
// The tool catalogue as clients see it: names, descriptions, argument vocabulary and the tools/list size budget.
import { describe, expect, it } from 'vitest';
import {
  APPROVAL_SENTENCE,
  ARGUMENT_VOCABULARY,
  CORE_TOOLS,
  collectPropertyNames,
  EXPERIMENTAL_PREFIX,
  inputJsonSchema,
  READ_TOOLS,
  SHOP_SCOPES,
  ToolRegistry,
  WRITE_TOOLS,
} from '../src/index.ts';
import { outputJsonSchema, outputProblems } from './harness/output-schema.ts';
import { connect } from './helpers.ts';

const MAX_DESCRIPTION_CHARS = 600;
/** tools/list in bytes: a budget, so adding text is a decision (clients pay for it on every turn). Raised from
 * 24 KB for the Phase 6 tools (owner decision, 2026-12-14). */
const TOOLS_LIST_BUDGET_BYTES = 40_000;
/** tools/list with every write tool too (writes on, ADR-0024). */
const TOOLS_LIST_WITH_WRITES_BUDGET_BYTES = 55_000;

describe('catalogue', () => {
  it('registers cleanly', () => {
    const r = new ToolRegistry();
    for (const t of CORE_TOOLS) r.register(t);
    expect(r.list()).toHaveLength(CORE_TOOLS.length);
  });

  it('every tool declares an open output schema, and tools/list does not carry it by default (ADR-0041)', async () => {
    for (const t of CORE_TOOLS) {
      expect(t.outputSchema, t.name).toBeDefined();
      const closed = JSON.stringify(outputJsonSchema(t)).includes('"additionalProperties":false');
      expect(closed, t.name).toBe(false);
    }
    const { tools } = await (await connect()).client.listTools();
    expect(tools.filter((t) => t.outputSchema !== undefined)).toEqual([]);
  });

  it('the harness tells a field the schema does not name, a wrong type and a missing field', () => {
    const def = READ_TOOLS.find((t) => t.name === 'report_what_changed') as (typeof READ_TOOLS)[number];
    const good = {
      connection: 'default',
      window: { from: 'a', to: null },
      counts: [{ part: 'orders', changed: 1, exact: true }],
      ordersByState: [],
      items: [{ kind: 'order', id: 7, state: undefined }],
      totalCount: 1,
    };
    expect(outputProblems(def, good)).toEqual([]);
    expect(
      outputProblems(def, { ...good, totalCount: undefined, extra: 1, items: [{ kind: 'order', id: true }] }),
    ).toEqual([
      '$.totalCount: missing',
      '$.items[].id: boolean, not number or string',
      '$.extra: not in the output schema',
    ]);
  });

  it('every tool declares a valid shop scope (the reasons table is checked by scripts/check-shop-scope.ts)', () => {
    for (const t of CORE_TOOLS) expect(SHOP_SCOPES as readonly string[], t.name).toContain(t.shopScope);
  });

  it('every description is purpose-first, bounded, says whether it pages and names a related tool', () => {
    const names = CORE_TOOLS.map((t) => t.name);
    for (const t of CORE_TOOLS) {
      expect(t.description.length, t.name).toBeLessThanOrEqual(MAX_DESCRIPTION_CHARS);
      if (t.kind === 'read')
        expect(t.description, t.name).toMatch(/Paged: pass nextCursor back as cursor\.|Not paged\./);
      else {
        // Writes (ADR-0024): experimental first, and how approval works.
        expect(t.description.startsWith(EXPERIMENTAL_PREFIX), t.name).toBe(true);
        expect(t.description, t.name).toContain(APPROVAL_SENTENCE);
      }
      expect(t.description, t.name).toMatch(/^[A-Z][a-z]+ /);
      if (t.name !== 'whoami')
        expect(
          names.some((n) => n !== t.name && t.description.includes(n)),
          t.name,
        ).toBe(true);
      if (t.cost >= 5)
        expect(t.description, t.name).toMatch(new RegExp(`Cold call: up to ${t.cost} Mirakl requests`));
    }
  });

  it('descriptions do not overlap too much', () => {
    // The sentences every write tool must carry (ADR-0024) are mandated, so they do not count as overlap.
    const words = (s: string) =>
      new Set(
        s
          .replace(EXPERIMENTAL_PREFIX, '')
          .replace(APPROVAL_SENTENCE, '')
          .toLowerCase()
          .match(/[a-z]{4,}/g) ?? [],
      );
    for (const a of CORE_TOOLS) {
      for (const b of CORE_TOOLS) {
        if (a.name >= b.name) continue;
        const x = words(a.description);
        const y = words(b.description);
        const inter = [...x].filter((w) => y.has(w)).length;
        const jaccard = inter / (x.size + y.size - inter);
        expect(jaccard, `${a.name} vs ${b.name}`).toBeLessThan(0.3);
      }
    }
  });

  it('composites declare the tools they read; only composites do', () => {
    const names = new Set(CORE_TOOLS.map((t) => t.name));
    for (const t of CORE_TOOLS) {
      if (t.group === 'reports') {
        expect(t.reads?.length ?? 0, t.name).toBeGreaterThan(0);
        for (const r of t.reads ?? []) {
          expect(names.has(r), `${t.name} reads ${r}`).toBe(true);
          expect(r, t.name).not.toBe(t.name);
        }
      } else {
        expect(t.reads, t.name).toBeUndefined();
      }
    }
  });

  it('uses only the shared argument vocabulary at the top level', () => {
    for (const t of CORE_TOOLS) {
      const props = Object.keys((inputJsonSchema(t)['properties'] ?? {}) as Record<string, unknown>);
      for (const p of props) expect(ARGUMENT_VOCABULARY, `${t.name}.${p}`).toContain(p);
      expect([...collectPropertyNames(inputJsonSchema(t))].length).toBeGreaterThan(0);
    }
  });

  it('keeps tools/list within its budget', async () => {
    const t = await connect();
    const list = await t.client.listTools();
    expect(list.tools.map((x) => x.name).sort()).toEqual(READ_TOOLS.map((x) => x.name).sort());
    expect(JSON.stringify(list).length).toBeLessThanOrEqual(TOOLS_LIST_BUDGET_BYTES);
    for (const tool of list.tools) expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
    const all = await (await connect(undefined, undefined, { tools: CORE_TOOLS })).client.listTools();
    expect(JSON.stringify(all).length).toBeLessThanOrEqual(TOOLS_LIST_WITH_WRITES_BUDGET_BYTES);
    const writes = new Set(WRITE_TOOLS.map((w) => w.name));
    for (const tool of all.tools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(!writes.has(tool.name));
      if (writes.has(tool.name)) expect(tool.annotations?.idempotentHint, tool.name).toBe(false);
    }
  });

  it('lists prompts and the reference resources', async () => {
    const t = await connect();
    expect((await t.client.listPrompts()).prompts.map((p) => p.name).sort()).toEqual([
      'catalog-import-help',
      'daily-operations',
      'incident-follow-up',
      'investigate-import',
      'investigate-order',
      'orders-needing-attention',
      'shop-review',
    ]);
    expect((await t.client.listResources()).resources.map((r) => r.uri).sort()).toEqual([
      'mirakl-bridge://reference/api-codes',
      'mirakl-bridge://reference/imports',
      'mirakl-bridge://reference/orders',
      'mirakl-bridge://reference/roles',
    ]);
    const res = await t.client.readResource({ uri: 'mirakl-bridge://reference/orders' });
    expect(JSON.stringify(res)).toContain('WAITING_ACCEPTANCE');
  });

  it('registry refuses secret-like arguments and write tools without the pipeline', async () => {
    const { z } = await import('zod');
    const r = new ToolRegistry();
    const base = {
      title: 'X',
      description: 'A test tool that does a thing.',
      group: 'orders' as const,
      roles: ['operator' as const],
      cost: 1,
      shopScope: 'global' as const,
      handler: async () => ({ text: '' }),
    };
    expect(() =>
      r.register({
        ...base,
        name: 'bad_secret',
        kind: 'read',
        inputSchema: z.object({ api_key: z.string() }),
      }),
    ).toThrow(/secret-like/);
    expect(() =>
      r.register({ ...base, name: 'bad_write', kind: 'write', inputSchema: z.object({}) }),
    ).toThrow(/writes group/);
    expect(() =>
      r.register({ ...base, name: 'bad_write2', kind: 'write', group: 'writes', inputSchema: z.object({}) }),
    ).toThrow(/write spec with plan/);
    expect(() =>
      r.register({
        ...base,
        name: 'bad_group',
        kind: 'read',
        group: 'writes',
        inputSchema: z.object({}),
      } as never),
    ).toThrow(/read tool has no write spec/);
    expect(() =>
      r.register({ ...base, name: 'bad_roles', kind: 'read', roles: [], inputSchema: z.object({}) }),
    ).toThrow(/roles/);
  });

  it('offers tools by the roles of the configured connections', () => {
    const r = new ToolRegistry();
    for (const t of CORE_TOOLS) r.register(t);
    const seller = r.select({ roles: ['seller'] }).map((t) => t.name);
    expect(seller).not.toContain('list_shops');
    expect(seller).toContain('search_orders');
    expect(r.select({ roles: ['operator'] }).map((t) => t.name)).toContain('list_shops');
  });
});
