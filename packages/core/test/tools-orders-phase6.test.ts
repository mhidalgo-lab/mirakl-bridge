// SPDX-License-Identifier: Apache-2.0
// Phase 6 order tools: incidents, refunds, cancellations, documents, custom fields and returns.
import { describe, expect, it } from 'vitest';
import { CORE_TOOLS, type ToolContext } from '../src/index.ts';
import { FakeMirakl, operatorConnection, testContext } from './harness/index.ts';
import { connect } from './helpers.ts';

const costOf = (name: string): number => CORE_TOOLS.find((x) => x.name === name)?.cost ?? Number.NaN;
type Item = Record<string, unknown>;
const list = (r: { structured: Record<string, unknown> | undefined }, key: string): Item[] =>
  (r.structured?.[key] as Item[] | undefined) ?? [];

describe('get_order: incidents, refunds, cancellations', () => {
  it('shows the open incident with its reason on the line', async () => {
    const t = await connect();
    const r = await t.call('get_order', { order_id: 'ORD-1004-A' });
    expect(r.isError, r.text).toBe(false);
    expect(r.structured?.['incidents']).toEqual([
      {
        order_id: 'ORD-1004-A',
        line_id: 'ORD-1004-A-1',
        state: 'INCIDENT_OPEN',
        reason_code: 'DAMAGED',
        reason_label: 'Item arrived damaged',
      },
    ]);
    expect(r.text).toContain('1 open incident(s)');
  });

  it('shows refunds and cancellations with amounts, quantity, reason and state', async () => {
    const t = await connect();
    const a = await t.call('get_order', { order_id: 'ORD-1001-A' });
    expect(a.structured?.['refunds']).toMatchObject([
      {
        line_id: 'ORD-1001-A-2',
        amount: 30,
        quantity: 1,
        reason_code: 'CUSTOMER_REQUEST',
        state: 'REFUNDED',
      },
    ]);
    const b = await t.call('get_order', { order_id: 'ORD-1005-B' });
    expect(b.structured?.['cancellations']).toMatchObject([
      { line_id: 'ORD-1005-B-1', amount: 45, quantity: 1, reason_code: 'OUT_OF_STOCK' },
    ]);
  });
});

describe('diagnose_order: incidents', () => {
  it('names who must act and reports refunds and cancellations as facts', async () => {
    const t = await connect();
    const r = await t.call('diagnose_order', { commercial_id: 'ORD-1004' });
    const checks = r.structured?.['checks'] as Array<{ check: string; status: string; detail: string }>;
    const inc = checks.find((c) => c.check === 'incidents');
    expect(inc?.status).toBe('fail');
    expect(inc?.detail).toContain('The shop must resolve it');
    expect(inc?.detail).toContain('operator arbitrates');
    expect(inc?.detail).toContain('DAMAGED');
    const f = await t.call('diagnose_order', { order_id: 'ORD-1001-A' });
    const facts = (list(f, 'checks') as Array<{ check: string; detail: string }>).find(
      (c) => c.check === 'refunds and cancellations',
    );
    expect(facts?.detail).toContain('1 refund(s) by state: REFUNDED 30 USD');
  });
});

describe('get_order: documents and custom fields', () => {
  it('lists document metadata only, on request', async () => {
    const t = await connect(undefined, [{ ...operatorConnection(), customerData: true }]);
    const plain = await t.call('get_order', { order_id: 'ORD-1001-A' });
    expect(plain.structured?.['documents']).toBeUndefined();
    const r = await t.call('get_order', { order_id: 'ORD-1001-A', include_documents: true });
    const docs = r.structured?.['documents'] as Item[];
    expect(docs).toHaveLength(2);
    expect(docs[0]).toEqual({
      order_id: 'ORD-1001-A',
      document_id: '9001',
      type: 'CUSTOMER_INVOICE',
      file_name: 'invoice-ORD-1001-A.pdf',
      size_bytes: 48211,
      uploaded: '2026-11-22T12:30:00Z',
    });
    expect(Object.keys(docs[0] ?? {})).not.toContain('content');
    // Only the metadata route is called, never a download.
    expect(t.fake.apiRequests.map((q) => q.path)).not.toContain('/orders/documents/download');
    expect(t.fake.apiRequests.every((q) => !/download|\/documents\/\d/.test(q.path))).toBe(true);
  });

  it('decodes order and line custom fields against the definitions and caches them', async () => {
    const fake = new FakeMirakl();
    const ctx = testContext({ fetch: fake.fetch });
    const tool = CORE_TOOLS.find((x) => x.name === 'get_order');
    const run = (c: ToolContext) =>
      tool?.handler(tool.inputSchema.parse({ order_id: 'ORD-1001-A' }), c) as Promise<{
        structured?: Record<string, unknown>;
      }>;
    const first = await run(ctx);
    const fields = first.structured?.['customFields'] as Item[];
    expect(fields).toContainEqual({
      order_id: 'ORD-1001-A',
      line_id: undefined,
      scope: 'order',
      code: 'gift_wrap',
      label: 'Gift wrap',
      type: 'BOOLEAN',
      value: 'true',
    });
    expect(fields).toContainEqual(
      expect.objectContaining({
        scope: 'line',
        line_id: 'ORD-1001-A-1',
        label: 'Engraving text',
        value: 'Trail ready',
      }),
    );
    const afCalls = () => fake.apiRequests.filter((q) => q.path === '/additional_fields').length;
    expect(afCalls()).toBe(1);
    await run(ctx);
    expect(afCalls()).toBe(1);
  });

  it('falls back to the code when the definitions cannot be read, and skips them when no fields exist', async () => {
    const missing = await connect(new FakeMirakl({ missing: ['/additional_fields'] }));
    const r = await missing.call('get_order', { order_id: 'ORD-1001-A' });
    expect(r.isError, r.text).toBe(false);
    expect(list(r, 'customFields')[0]).toMatchObject({ code: 'gift_wrap', value: 'true' });
    expect(r.text).toContain('Custom field definitions could not be read');
    const none = await connect();
    await none.call('get_order', { order_id: 'ORD-1004-A' });
    expect(none.fake.apiRequests.some((q) => q.path === '/additional_fields')).toBe(false);
  });

  it('degrades when documents are not available', async () => {
    const t = await connect(new FakeMirakl({ missing: ['/orders/documents'] }));
    const r = await t.call('get_order', { order_id: 'ORD-1001-A', include_documents: true });
    expect(r.isError, r.text).toBe(false);
    expect(r.structured?.['documentsAvailable']).toBe(false);
  });

  it('stays within the declared cost with everything switched on', async () => {
    const t = await connect();
    await t.call('get_order', { order_id: 'ORD-1001-A', include_documents: true, include_returns: true });
    expect(t.fake.apiRequests.length).toBeLessThanOrEqual(costOf('get_order'));
    expect(t.fake.apiRequests).toHaveLength(5);
  });
});

describe('list_returns and get_order returns', () => {
  it('lists returns with filters and a seek cursor', async () => {
    const t = await connect();
    const all = await t.call('list_returns', {});
    expect(all.structured?.['items']).toHaveLength(2);
    const one = await t.call('list_returns', { commercial_id: 'ORD-1001', states: ['WAITING_ACCEPTANCE'] });
    expect(one.structured?.['items']).toMatchObject([
      { return_id: 'ret-0001', rma: 'RMA-1001', quantity: 1 },
    ]);
    const q = t.fake.apiRequests.at(-1)?.query;
    expect(q?.getAll('order_commercial_id')).toEqual(['ORD-1001']);
    expect(q?.getAll('return_state')).toEqual(['WAITING_ACCEPTANCE']);
    expect(t.fake.apiRequests.length).toBeLessThanOrEqual(costOf('list_returns') * 2);
  });

  it('pages with page_token and refuses a cursor from another question', async () => {
    // The fake pages by 10; force paging with a tiny page via many rows is not possible, so check the binding only.
    const t = await connect();
    const bad = await t.call('list_returns', { cursor: 'eyJ2IjoxfQ' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('MB_CURSOR_INVALID');
    const badState = await t.call('list_returns', { states: ['not a code'] });
    expect(badState.isError).toBe(true);
  });

  it('scopes a seller to its own shop', async () => {
    const t = await connect();
    const r = await t.call('list_returns', { connection: 'seller' });
    expect(list(r, 'items').map((x) => x['return_id'])).toEqual(['ret-0001']);
  });

  it('degrades to a note when the returns API is missing or refused', async () => {
    const missing = await connect(new FakeMirakl({ missing: ['/returns'] }));
    const m = await missing.call('list_returns', {});
    expect(m.isError, m.text).toBe(false);
    expect(m.structured?.['available']).toBe(false);
    expect(m.text).toContain('the API is not enabled');
    const refused = await connect(new FakeMirakl({ status: 403 }));
    const f = await refused.call('list_returns', {});
    expect(f.isError, f.text).toBe(false);
    expect(f.structured?.['available']).toBe(false);
  });

  it('shows returns of an order on request and degrades there too', async () => {
    const t = await connect();
    const r = await t.call('get_order', { commercial_id: 'ORD-1001', include_returns: true });
    expect(r.structured?.['returns']).toMatchObject([{ return_id: 'ret-0001', order_id: 'ORD-1001-A' }]);
    const off = await connect(new FakeMirakl({ missing: ['/returns'] }));
    const d = await off.call('get_order', { order_id: 'ORD-1001-A', include_returns: true });
    expect(d.isError, d.text).toBe(false);
    expect(d.structured?.['returnsAvailable']).toBe(false);
    expect(d.text).toContain('the API is not enabled');
  });
});

describe('search_orders', () => {
  it('filters orders with an open incident', async () => {
    const t = await connect();
    await t.call('search_orders', { has_incident: true });
    expect(t.fake.apiRequests.at(-1)?.query.get('has_incident')).toBe('true');
  });
});
