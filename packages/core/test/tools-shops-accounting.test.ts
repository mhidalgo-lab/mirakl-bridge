// SPDX-License-Identifier: Apache-2.0
// get_shop (P6-09) and list_accounting_documents (P6-08) over the fake marketplace.
import { describe, expect, it } from 'vitest';
import { CORE_TOOLS } from '../src/index.ts';
import {
  FakeMirakl,
  INVOICES,
  operatorConnection,
  SHOP_PRIVATE_FIELDS,
  sellerConnection,
} from './harness/index.ts';
import { connect } from './helpers.ts';

const cost = (name: string) => CORE_TOOLS.find((t) => t.name === name)?.cost ?? 0;
const accountingOperator = () => ({ ...operatorConnection(), accounting: true });
const accountingSeller = () => ({ ...sellerConnection(), accounting: true });

describe('get_shop', () => {
  it('shows an operator one shop with KPIs in hours and its documents', async () => {
    const t = await connect();
    const r = await t.call('get_shop', { shop_id: 2001 });
    expect(r.isError, r.text).toBe(false);
    expect(r.structured?.['shop']).toMatchObject({
      shop_id: 2001,
      state: 'OPEN',
      kyc_status: 'APPROVED',
      approval_rate: 98.5,
      approval_delay_hours: 1,
      message_response_delay_hours: 2,
      grade: 4.7,
      evaluations_count: 42,
      offers_count: 3,
      orders_count: 310,
    });
    expect(r.structured?.['documents']).toHaveLength(2);
    expect(r.text).toContain('registration.pdf');
    expect(t.fake.apiRequests.map((q) => q.path)).toEqual(['/shops', '/shops/documents']);
    expect(t.fake.apiRequests[1]?.query.get('shop_ids')).toBe('2001');
    expect(t.fake.apiRequests.length).toBeLessThanOrEqual(cost('get_shop'));
  });

  it('shows missing KPIs as unknown, not zero, and the suspension fields', async () => {
    const t = await connect();
    const r = await t.call('get_shop', { shop_id: 2003 });
    expect(r.structured?.['shop']).toMatchObject({
      state: 'SUSPENDED',
      suspension_type: 'MANUAL',
      kyc_status: 'REFUSED',
      approval_rate: 62,
    });
    expect(r.text).toMatch(/grade\s*\|?\s*,?\s*unknown/);
    expect(r.text).toContain('Mirakl did not report: grade');
    expect(r.structured?.['documents']).toHaveLength(0);
  });

  it('can skip the documents call', async () => {
    const t = await connect();
    const r = await t.call('get_shop', { shop_id: 2001, include_documents: false });
    expect(r.structured?.['documents']).toBeUndefined();
    expect(t.fake.apiRequests).toHaveLength(1);
  });

  it('reads the own shop of a seller credential and refuses shop_id before any request', async () => {
    const t = await connect();
    const r = await t.call('get_shop', { connection: 'seller' });
    expect(r.isError, r.text).toBe(false);
    expect(r.structured?.['shop']).toMatchObject({ shop_id: 2001, grade: 4.7 });
    expect(t.fake.apiRequests.map((q) => q.path)).toEqual(['/account', '/shops/documents']);
    expect(t.fake.apiRequests.length).toBeLessThanOrEqual(cost('get_shop'));
    const t2 = await connect();
    const bad = await t2.call('get_shop', { connection: 'seller', shop_id: 2002 });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('MB_ROLE_UNSUPPORTED');
    expect(t2.fake.apiRequests).toHaveLength(0);
  });

  it('never shows bank, billing or contact details', async () => {
    const t = await connect();
    const secrets = [
      'XX00HARBOR000000000042',
      'HARBXXAA',
      'Ledger Keeper',
      '9 Ledger Row',
      'ops.desk@',
      '555 0142',
    ];
    for (const args of [{ shop_id: 2001 }, { connection: 'seller' }]) {
      const r = await t.call('get_shop', args);
      expect(r.isError, r.text).toBe(false);
      const all = r.text + JSON.stringify(r.structured);
      for (const s of secrets) expect(all, s).not.toContain(s);
    }
    // The fixture really carries them.
    expect(JSON.stringify(SHOP_PRIVATE_FIELDS)).toContain('HARBXXAA');
  });

  it('answers not found with a hint for an unknown shop', async () => {
    const t = await connect();
    const r = await t.call('get_shop', { shop_id: 9999 });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('MB_NOT_FOUND');
    expect(r.text).toContain('list_shops');
  });

  it('asks an operator for a shop id', async () => {
    const t = await connect();
    const r = await t.call('get_shop');
    expect(r.isError).toBe(true);
    expect(r.text).toContain('MB_INPUT_INVALID');
    expect(t.fake.apiRequests).toHaveLength(0);
  });
});

describe('list_accounting_documents', () => {
  it('is refused without the flag, before any request', async () => {
    const t = await connect();
    const r = await t.call('list_accounting_documents');
    expect(r.isError).toBe(true);
    expect(r.text).toContain('MB_TOOL_DISABLED');
    expect(r.text).toContain('MB_ACCOUNTING=true');
    expect(t.fake.requests).toHaveLength(0);
    const s = await t.call('list_accounting_documents', { connection: 'seller' });
    expect(s.isError).toBe(true);
    expect(t.fake.requests).toHaveLength(0);
  });

  it('lists invoices and credit notes for an operator when accounting is on', async () => {
    const t = await connect(new FakeMirakl(), [accountingOperator()]);
    const r = await t.call('list_accounting_documents');
    expect(r.isError, r.text).toBe(false);
    const autos = INVOICES.filter((i) => i['type'] === 'AUTO_INVOICE');
    expect(r.structured?.['totalCount']).toBe(autos.length);
    const items = r.structured?.['items'] as Array<Record<string, unknown>>;
    expect(items.map((i) => i['document_id'])).toEqual(autos.map((i) => String(i['invoice_id'])));
    expect(items[0]).toMatchObject({
      type: 'AUTO_INVOICE',
      currency: 'USD',
      total_excl_tax: 41.5,
      total_incl_tax: 49.8,
      payment_state: 'PAID',
    });
    expect(t.fake.apiRequests).toHaveLength(1);
    // No `type` is sent: Mirakl's own default (AUTO_INVOICE) applies; `ALL` is not a documented value.
    expect(t.fake.apiRequests[0]?.query.has('type')).toBe(false);
    expect(t.fake.apiRequests.length).toBeLessThanOrEqual(cost('list_accounting_documents'));
  });

  it('maps filters to the IV01 parameters', async () => {
    const t = await connect(new FakeMirakl(), [accountingOperator()]);
    const r = await t.call('list_accounting_documents', {
      shop_id: 2001,
      kind: 'MANUAL_CREDIT',
      created_from: '2026-12-01',
      created_to: '2026-12-31',
    });
    expect(r.structured?.['items']).toHaveLength(1);
    const q = t.fake.apiRequests[0]?.query;
    expect(q?.get('shop')).toBe('2001');
    expect(q?.get('type')).toBe('MANUAL_CREDIT');
    expect(q?.get('start_date')).toBe('2026-12-01');
    expect(q?.get('end_date')).toBe('2026-12-31T23:59:59Z');
  });

  it('pages with an offset cursor', async () => {
    const t = await connect(new FakeMirakl(), [accountingOperator()]);
    const first = await t.call('list_accounting_documents', { limit: 1 });
    const cursor = first.structured?.['nextCursor'] as string;
    expect(cursor).toBeTypeOf('string');
    const second = await t.call('list_accounting_documents', { limit: 1, cursor });
    expect(t.fake.apiRequests.at(-1)?.query.get('offset')).toBe('1');
    expect(second.structured?.['items']).toHaveLength(1);
    const other = await t.call('list_accounting_documents', { kind: 'AUTO_INVOICE', cursor });
    expect(other.isError).toBe(true);
  });

  it('shows a seller only its own documents and refuses shop_id', async () => {
    const t = await connect(new FakeMirakl(), [accountingSeller()]);
    const r = await t.call('list_accounting_documents', { connection: 'seller' });
    expect(r.isError, r.text).toBe(false);
    const items = r.structured?.['items'] as Array<{ shop_id: number }>;
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.shop_id === 2001)).toBe(true);
    const n = t.fake.requests.length;
    const bad = await t.call('list_accounting_documents', { connection: 'seller', shop_id: 2002 });
    expect(bad.isError).toBe(true);
    expect(t.fake.requests.length).toBe(n);
  });

  it('does not accept a connection created without the flag even when others have it', async () => {
    const plain = operatorConnection('plain');
    const t = await connect(new FakeMirakl(), [accountingOperator(), plain]);
    const r = await t.call('list_accounting_documents', { connection: 'plain' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('MB_TOOL_DISABLED');
  });
});
