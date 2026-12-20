// SPDX-License-Identifier: Apache-2.0
// Reference resources: listed, readable, small, generated from the tables the tools use, and free of upstream data.
import { describe, expect, it } from 'vitest';
import {
  CORE_TOOLS,
  definedOperations,
  IMPORT_STATUS_MEANING,
  OPERATION_MEANING,
  RESOURCES,
  resourcesFor,
  TOOL_OPERATIONS,
  UNUSED_OPERATIONS,
} from '../src/index.ts';
import { ORDER_STATES, STATE_MEANING } from '../src/mirakl/normalize.ts';
import { IMPORT_KIND_TABLE } from '../src/tools/imports/imports.ts';
import { FakeMirakl } from './harness/index.ts';
import { connect } from './helpers.ts';

const MAX_RESOURCE_CHARS = 8_000;

async function read(uri: string): Promise<string> {
  // The full catalogue, writes included, so the resources describe every tool.
  const t = await connect(new FakeMirakl(), undefined, { tools: CORE_TOOLS });
  const r = await t.client.readResource({ uri });
  return r.contents.map((c) => ('text' in c ? c.text : '')).join('\n');
}

describe('reference resources', () => {
  it('lists and reads every resource under the reference prefix, each small', async () => {
    const t = await connect(new FakeMirakl());
    const listed = (await t.client.listResources()).resources.map((r) => r.uri).sort();
    expect(listed).toEqual(RESOURCES.map((r) => r.uri).sort());
    expect(new Set(listed).size).toBe(listed.length);
    for (const res of RESOURCES) {
      expect(res.uri, res.id).toMatch(/^mirakl-bridge:\/\/reference\/[a-z-]+$/);
      const text = await read(res.uri);
      expect(text.length, res.id).toBeGreaterThan(200);
      expect(text.length, res.id).toBeLessThanOrEqual(MAX_RESOURCE_CHARS);
    }
  });

  it('the orders resource carries every order state and its meaning, and points to reasons without inventing codes', async () => {
    const text = await read('mirakl-bridge://reference/orders');
    for (const state of ORDER_STATES) expect(text, state).toContain(`\`${state}\``);
    for (const [state, meaning] of Object.entries(STATE_MEANING)) {
      expect(text, state).toContain(`\`${state}\``);
      expect(text, state).toContain(meaning);
    }
    expect(text).toContain('INCIDENT_OPEN');
    expect(text).toContain('list_reference_data');
  });

  it('the imports resource covers every import kind, its calls and every status', async () => {
    const text = await read('mirakl-bridge://reference/imports');
    for (const [kind, k] of Object.entries(IMPORT_KIND_TABLE)) {
      expect(text, kind).toContain(`\`${kind}\``);
      expect(text, kind).toContain(k.status.code);
      expect(text, kind).toContain(k.errors.code);
    }
    for (const status of Object.keys(IMPORT_STATUS_MEANING)) expect(text, status).toContain(`\`${status}\``);
  });

  it('every defined operation has a glossary entry, and no entry is for an unknown code', async () => {
    const codes = definedOperations().map((o) => o.code);
    for (const code of codes) expect(OPERATION_MEANING[code], code).toBeTruthy();
    for (const code of Object.keys(OPERATION_MEANING)) expect(codes, code).toContain(code);
    const text = await read('mirakl-bridge://reference/api-codes');
    for (const op of definedOperations()) {
      expect(text, op.code).toContain(`| ${op.code} |`);
      expect(text, op.code).toContain(op.path);
    }
  });

  it('the roles resource lists every tool with its roles and the operator-only parameters', async () => {
    const text = await read('mirakl-bridge://reference/roles');
    for (const tool of CORE_TOOLS) {
      const row = text.split('\n').find((l) => l.startsWith(`| \`${tool.name}\` |`));
      expect(row, tool.name).toBeDefined();
      const cells = (row ?? '').split('|').map((c) => c.trim());
      expect(cells[3] === 'yes', `${tool.name} operator`).toBe(tool.roles.includes('operator'));
      expect(cells[4] === 'yes', `${tool.name} seller`).toBe(tool.roles.includes('seller'));
    }
    // search_orders' operator-only filters come from the operation's parameter roles.
    expect(text).toMatch(/\| OR11 \| `shop_ids` \| operator \|/);
  });

  it('every tool has an operation list: known codes its roles can call, and every defined operation is used', () => {
    const ops = new Map(definedOperations().map((o) => [o.code, o]));
    expect(Object.keys(TOOL_OPERATIONS).sort()).toEqual(CORE_TOOLS.map((t) => t.name).sort());
    const used = new Set<string>();
    for (const tool of CORE_TOOLS)
      for (const code of TOOL_OPERATIONS[tool.name] ?? []) {
        const op = ops.get(code);
        expect(op, `${tool.name} ${code}`).toBeDefined();
        expect(
          tool.roles.some((r) => op?.roles.includes(r)),
          `${tool.name} ${code} roles`,
        ).toBe(true);
        used.add(code);
      }
    expect([...ops.keys()].filter((c) => !used.has(c)).sort()).toEqual([...UNUSED_OPERATIONS].sort());
  });

  it('lists only the tools the caller is served, and the operations those tools use', async () => {
    const tools = CORE_TOOLS.filter((t) => ['whoami', 'search_orders', 'list_threads'].includes(t.name));
    const t = await connect(new FakeMirakl(), undefined, { tools });
    const read = async (uri: string) =>
      (await t.client.readResource({ uri })).contents.map((c) => ('text' in c ? c.text : '')).join('\n');
    const roles = await read('mirakl-bridge://reference/roles');
    for (const tool of CORE_TOOLS) {
      const row = `| \`${tool.name}\` |`;
      expect(roles.includes(row), tool.name).toBe(tools.includes(tool));
    }
    // accounting is not served: its tool and its operation are not named anywhere.
    const codes = await read('mirakl-bridge://reference/api-codes');
    expect(codes).not.toContain('list_accounting_documents');
    expect(codes).not.toContain('IV01');
    for (const code of ['V01', 'OR11', 'M11']) expect(codes, code).toContain(`| ${code} |`);
    expect(codes).not.toContain('| P51 |');
    expect(roles).not.toContain('| IV01 |');
    // orders and imports guides follow the tools: orders yes (search_orders), imports no.
    const listed = (await t.client.listResources()).resources.map((r) => r.uri);
    expect(listed).toContain('mirakl-bridge://reference/orders');
    expect(listed).not.toContain('mirakl-bridge://reference/imports');
    expect(resourcesFor(tools).map((r) => r.id)).toEqual([
      'orders-reference',
      'api-codes-reference',
      'roles-reference',
    ]);
  });

  it('a caller with accounting served sees it, and the full catalogue gives every resource', () => {
    expect(resourcesFor(CORE_TOOLS).map((r) => r.id)).toEqual(RESOURCES.map((r) => r.id));
    expect(RESOURCES).toHaveLength(4);
    const acc = CORE_TOOLS.filter((t) => t.name === 'list_accounting_documents');
    expect(resourcesFor(acc).find((r) => r.id === 'api-codes-reference')?.text).toContain('| IV01 |');
  });

  it('resources are static: no upstream data and no secrets', async () => {
    const fake = new FakeMirakl({ poison: 'CANARY-RES-1' });
    const t = await connect(fake);
    for (const res of RESOURCES) {
      const r = await t.client.readResource({ uri: res.uri });
      expect(JSON.stringify(r), res.id).not.toContain('CANARY-RES-1');
    }
    expect(fake.requests).toHaveLength(0);
  });
});
