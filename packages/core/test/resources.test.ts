// SPDX-License-Identifier: Apache-2.0
// Reference resources: listed, readable, small, generated from the tables the tools use, and free of upstream data.
import { describe, expect, it } from 'vitest';
import {
  CORE_TOOLS,
  definedOperations,
  IMPORT_STATUS_MEANING,
  OPERATION_MEANING,
  RESOURCES,
} from '../src/index.ts';
import { ORDER_STATES, STATE_MEANING } from '../src/mirakl/normalize.ts';
import { IMPORT_KIND_TABLE } from '../src/tools/imports/imports.ts';
import { FakeMirakl } from './harness/index.ts';
import { connect } from './helpers.ts';

const MAX_RESOURCE_CHARS = 8_000;

async function read(uri: string): Promise<string> {
  const t = await connect(new FakeMirakl());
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
