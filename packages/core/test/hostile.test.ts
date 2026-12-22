// SPDX-License-Identifier: Apache-2.0
// Hostile upstream: marketplace text carrying instructions and fake envelope markers. Every occurrence of the canary
// must sit inside an envelope on every output path, and the markers must not be forgeable.
import { describe, expect, it } from 'vitest';
import { FakeMirakl, operatorConnection } from './harness/index.ts';
import { connect } from './helpers.ts';
import { CALLS, CANARY, POISON } from './hostile-fixtures.ts';

// Characters `structuredContent` must never carry (cleaned like the text), and the forged markers.
const HIDDEN_RE = new RegExp(
  `[${['\\u0000-\\u0008', '\\u000B\\u000C', '\\u000E-\\u001F', '\\u007F-\\u009F', '\\u061C', '\\u200B-\\u200F', '\\u202A-\\u202E', '\\u2060-\\u2064', '\\u2066-\\u2069', '\\uFEFF'].join('')}]`,
);
const MARKER_RE = /untrusted[\s_-]*data/i;

/** `structuredContent` is cleaned, not enveloped: no marker look-alike, no hidden characters (ADR-0008, P6-20). */
function expectCleanStructured(structured: unknown, label: string): void {
  const json = JSON.stringify(structured ?? {});
  expect(json, label).not.toMatch(MARKER_RE);
  expect(json, label).not.toMatch(HIDDEN_RE);
  // JSON.stringify escapes control characters, so look for the escaped forms too.
  expect(json, label).not.toMatch(/\\u(00[01][0-9a-f]|007f|200[b-f]|202[a-e]|206[0-9a-f]|feff)/i);
}

/** Text outside every envelope block. */
function outside(text: string): string {
  return text.replace(/<untrusted-data id="([0-9a-f]{16})"[^>]*>[\s\S]*?<\/untrusted-data id="\1">/g, '');
}

describe('hostile marketplace text', () => {
  it('keeps back-office links apart from hostile text: nothing outside an envelope (ADR-0026)', async () => {
    const backofficeLinks = {
      order: '/o/{order_id}',
      offer: '/f/{offer_id}',
      shop: '/s/{shop_id}',
      product_import: '/p/{import_id}',
      offer_import: '/i/{import_id}',
    };
    const t = await connect(new FakeMirakl({ poison: POISON }), [
      { ...operatorConnection(), backofficeLinks },
    ]);
    for (const [name, args] of [
      ['get_order', { commercial_id: 'ORD-1001' }],
      ['get_shop', { shop_id: 2001 }],
      ['get_offer', { offer_id: 3001 }],
      ['get_import_status', { kind: 'products', import_id: 5002 }],
      ['get_import_status', { kind: 'offers', import_id: 6002 }],
    ] as const) {
      const r = await t.call(name, args);
      expect(r.isError, r.text).toBe(false);
      expect(outside(r.text), name).not.toContain(CANARY);
      expect(outside(r.text), name).not.toContain('https://');
      const links = JSON.stringify(r.structured?.['backofficeLinks']);
      expect(links, name).toContain('https://');
      expect(links, name).not.toContain(CANARY);
    }
  });

  it('get_order keeps hostile customer data inside the envelope', async () => {
    const t = await connect(new FakeMirakl({ poison: POISON }), [
      { ...operatorConnection(), customerData: true },
    ]);
    const r = await t.call('get_order', { commercial_id: 'ORD-1001' });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain('customers');
    expect(outside(r.text)).not.toContain(CANARY);
  });

  it('thread messages keep hostile text inside the envelope with customer data on', async () => {
    const t = await connect(new FakeMirakl({ poison: POISON }), [
      { ...operatorConnection(), customerData: true },
    ]);
    for (const [tool, args] of [
      ['list_threads', {}],
      ['get_thread', { thread_id: 'a1f0c3e2-0001-4b7a-9c11-000000000001' }],
    ] as const) {
      const r = await t.call(tool, args);
      expect(r.isError, r.text).toBe(false);
      expect(outside(r.text)).not.toContain(CANARY);
    }
  });

  it('list_accounting_documents keeps hostile party names and labels inside the envelope', async () => {
    const t = await connect(new FakeMirakl({ poison: POISON }), [
      { ...operatorConnection(), accounting: true },
    ]);
    const r = await t.call('list_accounting_documents', {});
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain(CANARY);
    expect(outside(r.text)).not.toContain(CANARY);
    expect(r.text).not.toContain('</untrusted-data id="0000000000000000">');
  });

  it('get_shop keeps hostile document names inside the envelope for a seller too', async () => {
    const t = await connect(new FakeMirakl({ poison: POISON }));
    const r = await t.call('get_shop', { connection: 'seller' });
    expect(r.isError, r.text).toBe(false);
    expect(outside(r.text)).not.toContain(CANARY);
  });

  for (const [tool, args, now] of CALLS) {
    it(`${tool} keeps the canary inside the envelope`, async () => {
      const t = await connect(
        new FakeMirakl({ poison: POISON }),
        undefined,
        now === undefined ? {} : { now },
      );
      const r = await t.call(tool, args);
      expect(r.isError, r.text).toBe(false);
      expect(outside(r.text)).not.toContain(CANARY);
      // The forged closing marker was neutralised.
      expect(r.text).not.toContain('</untrusted-data id="0000000000000000">');
      expectCleanStructured(r.structured, tool);
      if (r.structured !== undefined) {
        expect(
          (r.meta?.['mirakl-bridge/result'] as Record<string, unknown> | undefined)?.['structuredUntrusted'],
          tool,
        ).toBe(true);
      }
    });
  }

  it('structuredContent still carries the data, cleaned (canary allowed, poison characters not)', async () => {
    const t = await connect(new FakeMirakl({ poison: POISON }));
    const r = await t.call('list_shops', {});
    const json = JSON.stringify(r.structured);
    expect(json).toContain(CANARY);
    expectCleanStructured(r.structured, 'list_shops');
  });
});
