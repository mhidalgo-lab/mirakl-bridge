// SPDX-License-Identifier: Apache-2.0
// The Phase 6 operations (docs/RESEARCH.md, "Phase 6 APIs") against the fake instance: every operation answers with
// the documented shape, and a seller only sees its own shop. Tools have their own behaviour tests.
import { describe, expect, it } from 'vitest';
import { callMirakl, type Operation, operations } from '../src/index.ts';
import { FakeMirakl, operatorConnection, sellerConnection, testContext } from './harness/index.ts';

const noWait = { sleep: async () => {}, jitter: () => 0 };

async function call(
  op: Operation,
  input: Parameters<typeof callMirakl>[3] = {},
  role: 'operator' | 'seller' = 'operator',
) {
  const fake = new FakeMirakl();
  const ctx = testContext({ fetch: fake.fetch });
  const conn = role === 'operator' ? operatorConnection() : sellerConnection();
  return (await callMirakl(ctx, conn, op, input, noWait)) as { data: unknown; contentType?: string };
}

const body = (r: { data: unknown }) => r.data as Record<string, unknown>;
const rows = (r: { data: unknown }, key: string) => body(r)[key] as Array<Record<string, unknown>>;

describe('fake instance: Phase 6 operations', () => {
  it('lists threads with seek paging; entity_id needs entity_type', async () => {
    const first = await call(operations.THREADS);
    expect(rows(first, 'data')).toHaveLength(2);
    expect(body(first)['next_page_token']).toBe('t2');
    expect(rows(first, 'data')[0]?.['messages']).toBeUndefined();
    const byOrder = await call(operations.THREADS, {
      query: { entity_type: 'MMP_ORDER', entity_id: ['ORD-1004-A'], with_messages: true },
    });
    expect(rows(byOrder, 'data')).toHaveLength(1);
    expect(rows(byOrder, 'data')[0]?.['messages']).toHaveLength(2);
    await expect(call(operations.THREADS, { query: { entity_id: ['ORD-1004-A'] } })).rejects.toThrow();
  });

  it('reads one thread, scoped to the seller shop', async () => {
    const id = 'a1f0c3e2-0001-4b7a-9c11-000000000001';
    const t = await call(operations.THREAD, { path: { thread: id } });
    expect(body(t)['messages']).toHaveLength(2);
    await expect(
      call(operations.THREAD, { path: { thread: 'a1f0c3e2-0002-4b7a-9c11-000000000002' } }, 'seller'),
    ).rejects.toThrow();
  });

  it('lists order documents, document types and custom field definitions', async () => {
    const docs = await call(operations.ORDER_DOCUMENTS, { query: { order_ids: ['ORD-1001-A'] } });
    expect(rows(docs, 'order_documents')).toHaveLength(2);
    expect(
      rows(await call(operations.DOCUMENT_TYPES, { query: { entities: ['ORDER'] } }), 'documents'),
    ).toHaveLength(2);
    const fields = await call(operations.ADDITIONAL_FIELDS, { query: { entities: ['ORDER_LINE'] } });
    expect(rows(fields, 'additional_fields')).toHaveLength(1);
  });

  it('lists returns with repeated filters', async () => {
    expect(rows(await call(operations.RETURNS), 'data')).toHaveLength(2);
    expect(
      rows(await call(operations.RETURNS, { query: { return_state: ['CLOSED'] } }), 'data'),
    ).toHaveLength(1);
    expect(rows(await call(operations.RETURNS, {}, 'seller'), 'data')).toHaveLength(1);
  });

  it('lists offer and price imports and reads stock import status and reports', async () => {
    expect(rows(await call(operations.OFFER_IMPORTS), 'data')).toHaveLength(2);
    expect(rows(await call(operations.OFFER_IMPORTS, {}, 'seller'), 'data')).toHaveLength(1);
    const offer = await call(operations.OFFER_IMPORT, { path: { import: 6002 } });
    expect(body(offer)['has_error_report']).toBe(true);
    const offerReport = await call(operations.OFFER_IMPORT_ERRORS, { path: { import: 6002 } });
    expect(String(offerReport.data)).toContain('LH-SHADE-01');
    expect(
      rows(await call(operations.PRICE_IMPORTS, { query: { status: 'FAILED', shop_id: 2002 } }), 'data'),
    ).toHaveLength(1);
    const priceReport = await call(operations.PRICE_IMPORT_ERRORS, { path: { import: 'pri-7002' } });
    expect(String(priceReport.data)).toContain('LH-LAMP-01');
    const stock = await call(operations.STOCK_IMPORT, { path: { import: 'sto-8001' } });
    expect(body(stock)['lines_in_error']).toBe(1);
    const stockReport = await call(operations.STOCK_IMPORT_ERRORS, { path: { import: 'sto-8001' } });
    expect(String(stockReport.data)).toContain('LH-TENT-2P');
  });

  it('lists the seller offers and exports changed offers as CSV', async () => {
    expect(rows(await call(operations.SHOP_OFFERS, { query: { max: 10 } }, 'seller'), 'offers')).toHaveLength(
      2,
    );
    const csv = await call(operations.OFFERS_EXPORT, {
      query: { last_request_date: '2026-12-05T00:00:00Z' },
    });
    expect(String(csv.data).split('\n')).toHaveLength(3);
    const own = await call(
      operations.OFFERS_EXPORT,
      { query: { last_request_date: '2026-01-01T00:00:00Z' } },
      'seller',
    );
    expect(String(own.data).split('\n')).toHaveLength(3);
  });

  it('lists shop documents and accounting documents', async () => {
    const docs = await call(operations.SHOP_DOCUMENTS, { query: { shop_ids: [2001] } });
    expect(rows(docs, 'shop_documents')).toHaveLength(2);
    const sellerDocs = await call(operations.SHOP_DOCUMENTS, {}, 'seller');
    expect(rows(sellerDocs, 'shop_documents')[0]?.['shop_id']).toBeUndefined();
    expect(
      rows(await call(operations.ACCOUNTING_DOCUMENTS, { query: { max: 10 } }), 'invoices'),
    ).toHaveLength(2);
    expect(
      rows(
        await call(operations.ACCOUNTING_DOCUMENTS, { query: { type: 'AUTO_INVOICE', shop: 2001, max: 10 } }),
        'invoices',
      ),
    ).toHaveLength(1);
  });

  it('treats a missing invoice type as AUTO_INVOICE and rejects an unknown type with 400', async () => {
    const types = (await call(operations.ACCOUNTING_DOCUMENTS, { query: { max: 10 } })).data as {
      invoices: Array<{ type: string }>;
    };
    expect(types.invoices.every((i) => i.type === 'AUTO_INVOICE')).toBe(true);
    await expect(
      call(operations.ACCOUNTING_DOCUMENTS, { query: { type: 'ALL', max: 10 } }),
    ).rejects.toMatchObject({ code: 'MB_UPSTREAM_REJECTED' });
  });
});
