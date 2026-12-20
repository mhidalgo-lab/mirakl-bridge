// SPDX-License-Identifier: Apache-2.0
// update_offers (OF24, ADR-0024): offers read whole and sent back with only the asked-for fields changed, at most 10
// per call, extra confirmations for large price changes and a quantity going to zero, seller only.
import { describe, expect, it } from 'vitest';
import { MAX_OFFERS_PER_CALL } from '../src/tools/writes/update-offers.ts';
import { sellerConnection } from './harness/index.ts';
import { events, puts, type Setup, setup } from './write-helpers.ts';

const TOOL = 'update_offers';
const S = 'seller';
const sentOffers = (s: Setup): Array<Record<string, unknown>> =>
  ((s.fake.writes[0]?.body ?? {}) as { offers?: Array<Record<string, unknown>> }).offers ?? [];

describe('update_offers', () => {
  it('sends every field the read returned with only the changes replaced, and shows the diff and import id', async () => {
    const s = await setup();
    const r = await s.call({ connection: S, offers: [{ offer_id: 3002, price: 33 }] }, TOOL);
    expect(r.isError, r.text).toBe(false);
    expect(r.structured?.['status']).toBe('done');
    const message = String(s.elicitations[0]?.['message']);
    expect(message).toContain('Offer 3002 price (+10.0 %): 30 -> 33');
    expect(message).toContain('Offer 3002 SKU: "PP-STAKE-8"');
    expect(message).toContain('may be reset');
    expect(s.elicitations[0]?.['requestedSchema']).toMatchObject({ required: ['approve'] });
    expect(puts(s.fake)).toHaveLength(1);
    expect(puts(s.fake)[0]?.path).toBe('/offers');
    expect(s.fake.writes[0]?.body).toEqual({
      offers: [
        {
          shop_sku: 'PP-STAKE-8',
          product_id: 'PRD-STAKE-8',
          product_id_type: 'MIRAKL_PRODUCT_SKU',
          price: 33,
          quantity: 40,
          state_code: '11',
          leadtime_to_ship: 1,
          channels: ['WEB'],
          update_delete: 'update',
        },
      ],
    });
    expect(r.text).toContain('Offer import id');
    expect(r.text).toContain('9001');
    expect(r.text).toContain('get_import_status');
    expect(events(s)).toEqual(['write.proposed', 'write.approved', 'write.intent', 'write.outcome']);
  });

  it('keeps the other fields of the stored offer (nothing reset) when the read returned them', async () => {
    const s = await setup();
    await s.call({ connection: S, offers: [{ offer_id: 3001, quantity: 11 }] }, TOOL);
    const sent = sentOffers(s)[0];
    expect(sent?.['description']).toBe('Light two-person tent for trail use.');
    expect(sent?.['price']).toBe(159.9);
    expect(sent?.['quantity']).toBe(11);
  });

  it('changes several offers in one request', async () => {
    const s = await setup();
    const r = await s.call(
      {
        connection: S,
        offers: [
          { offer_id: 3001, price: 150, state_code: '12' },
          { offer_id: 3002, quantity: 35 },
        ],
      },
      TOOL,
    );
    expect(r.structured?.['status'], r.text).toBe('done');
    expect(puts(s.fake)).toHaveLength(1);
    expect(sentOffers(s)).toHaveLength(2);
    expect(String(s.elicitations[0]?.['message'])).toContain('Offer 3001 state: "11" -> "12"');
    // two offer reads in the plan, per round, plus the write: within the declared cost
    expect(s.fake.apiRequests.length).toBeLessThanOrEqual(2 * 2 + 1);
  });

  it('needs its own confirmation for a price change above the threshold: unticked is declined', async () => {
    const declined = await setup({ answer: { action: 'accept', content: { approve: true } } });
    const r = await declined.call({ connection: S, offers: [{ offer_id: 3002, price: 60 }] }, TOOL);
    expect(r.structured?.['status']).toBe('declined');
    expect(puts(declined.fake)).toHaveLength(0);
    const schema = declined.elicitations[0]?.['requestedSchema'] as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).toEqual(['approve', 'confirm_price_1']);
    expect(String(declined.elicitations[0]?.['message'])).toContain('(+100.0 %)');
    const ok = await setup({
      answer: { action: 'accept', content: { approve: true, confirm_price_1: true } },
    });
    const r2 = await ok.call({ connection: S, offers: [{ offer_id: 3002, price: 60 }] }, TOOL);
    expect(r2.structured?.['status'], r2.text).toBe('done');
    expect(puts(ok.fake)).toHaveLength(1);
  });

  it('asks again when the marketplace moved under an unchanged request (the preview is part of the fingerprint)', async () => {
    const s = await setup({ policy: 'panel', panel: true, elicitation: false });
    const first = await s.call({ connection: S, offers: [{ offer_id: 3002, price: 33 }] }, TOOL); // +10 %
    const id = String(first.structured?.['approvalId']);
    expect(s.approvals.approveOnPanel(id)).toBe('ok');
    s.fake.setOfferPrice(3002, 300); // now a 89 % cut that would need its own confirmation
    const r = await s.call({ connection: S, offers: [{ offer_id: 3002, price: 33 }], approval_id: id }, TOOL);
    expect(r.text).toMatch(/^MB_APPROVAL_INVALID: The change is not the one that was approved/);
    expect(puts(s.fake)).toHaveLength(0);
  });

  it('does not ask for a price confirmation at exactly the threshold', async () => {
    const s = await setup();
    await s.call({ connection: S, offers: [{ offer_id: 3002, price: 36 }] }, TOOL); // +20 %
    const schema = s.elicitations[0]?.['requestedSchema'] as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).toEqual(['approve']);
  });

  it('needs its own confirmation when a quantity goes to zero', async () => {
    const s = await setup({ answer: { action: 'accept', content: { approve: true } } });
    const r = await s.call({ connection: S, offers: [{ offer_id: 3002, quantity: 0 }] }, TOOL);
    expect(r.structured?.['status']).toBe('declined');
    const schema = s.elicitations[0]?.['requestedSchema'] as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).toEqual(['approve', 'confirm_zero_quantity_1']);
    expect(puts(s.fake)).toHaveLength(0);
    const ok = await setup({
      answer: { action: 'accept', content: { approve: true, confirm_zero_quantity_1: true } },
    });
    expect(
      (await ok.call({ connection: S, offers: [{ offer_id: 3002, quantity: 0 }] }, TOOL)).structured?.[
        'status'
      ],
    ).toBe('done');
  });

  it('refuses more than 10 offers, an offer with no change, duplicates and no-op values', async () => {
    const s = await setup();
    const many = Array.from({ length: MAX_OFFERS_PER_CALL + 1 }, () => ({ offer_id: 3001, price: 1 }));
    for (const offers of [
      many,
      [{ offer_id: 3001 }],
      [],
      [
        { offer_id: 3001, price: 100 },
        { offer_id: 3001, quantity: 1 },
      ],
      [{ offer_id: 3001, price: 159.9 }],
    ]) {
      const r = await s.call({ connection: S, offers }, TOOL);
      expect(r.isError, JSON.stringify(offers).slice(0, 50)).toBe(true);
    }
    expect(puts(s.fake)).toHaveLength(0);
    expect(s.elicitations).toHaveLength(0);
  });

  it('is for sellers only: an operator connection is refused before any request', async () => {
    const s = await setup();
    const r = await s.call({ offers: [{ offer_id: 3001, price: 150 }] }, TOOL);
    expect(r.text).toMatch(/^MB_ROLE_UNSUPPORTED/);
    expect(s.fake.requests).toHaveLength(0);
  });

  it('treats an unknown offer, or one of another shop, as not found', async () => {
    const s = await setup();
    for (const id of [9999, 3101]) {
      const r = await s.call({ connection: S, offers: [{ offer_id: id, price: 10 }] }, TOOL);
      expect(r.text, String(id)).toMatch(/^MB_NOT_FOUND/);
    }
    expect(s.elicitations).toHaveLength(0);
    expect(puts(s.fake)).toHaveLength(0);
  });

  it('outcomes: a Mirakl refusal is an error, a 502 is unknown, each sent once', async () => {
    const a = await setup({ fake: { writeStatus: 400 } });
    expect((await a.call({ connection: S, offers: [{ offer_id: 3002, price: 31 }] }, TOOL)).text).toMatch(
      /^MB_UPSTREAM_REJECTED/,
    );
    expect(puts(a.fake)).toHaveLength(1);
    const b = await setup({ fake: { writeStatus: 502 } });
    expect((await b.call({ connection: S, offers: [{ offer_id: 3002, price: 31 }] }, TOOL)).text).toMatch(
      /^MB_WRITE_OUTCOME_UNKNOWN/,
    );
    expect(puts(b.fake)).toHaveLength(1);
  });

  it('writes are off on a seller connection without the switch', async () => {
    const s = await setup({ connections: [sellerConnection()] });
    const r = await s.call({ connection: S, offers: [{ offer_id: 3002, price: 31 }] }, TOOL);
    expect(r.text).toMatch(/^MB_WRITES_OFF/);
  });
});
