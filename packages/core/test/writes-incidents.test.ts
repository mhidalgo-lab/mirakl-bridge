// SPDX-License-Identifier: Apache-2.0
// open_order_incident (OR62) and close_order_incident (OR63), ADR-0024.
import { describe, expect, it } from 'vitest';
import { puts, setup } from './write-helpers.ts';

const OPEN = 'open_order_incident';
const CLOSE = 'close_order_incident';

describe('open_order_incident', () => {
  it('shows the line state change and reason, sends one request with the exact body, and reads back', async () => {
    const s = await setup();
    const r = await s.call({ order_id: 'ORD-1001-A', line_id: 'ORD-1001-A-1', reason_code: 'DAMAGED' }, OPEN);
    expect(r.isError, r.text).toBe(false);
    expect(r.structured?.['status']).toBe('done');
    const message = String(s.elicitations[0]?.['message']);
    expect(message).toContain('Line state: "SHIPPED" -> "INCIDENT_OPEN"');
    expect(message).toContain('Reason code: "DAMAGED"');
    expect(message).toContain('Reason: "Item arrived damaged"');
    expect(puts(s.fake)).toHaveLength(1);
    expect(puts(s.fake)[0]?.path).toBe('/orders/ORD-1001-A/lines/ORD-1001-A-1/open_incident');
    expect(s.fake.writes[0]?.body).toEqual({ reason_code: 'DAMAGED' });
    expect(r.text).toContain('INCIDENT_OPEN');
    // order read, reasons read, write, read back: within the declared cost of 4
    expect(s.fake.apiRequests.filter((q) => q.method === 'GET').length).toBeLessThanOrEqual(2 * 2 + 1);
  });

  it('refuses an unknown reason code, and a reason of the other type, before proposing', async () => {
    const s = await setup();
    for (const code of ['NO_SUCH_REASON', 'RESOLVED']) {
      const r = await s.call({ order_id: 'ORD-1001-A', line_id: 'ORD-1001-A-1', reason_code: code }, OPEN);
      expect(r.text, code).toMatch(/^MB_INPUT_INVALID: The reason code is not an INCIDENT_OPEN reason/);
    }
    expect(s.elicitations).toHaveLength(0);
    expect(puts(s.fake)).toHaveLength(0);
  });

  it('refuses a line that already has an incident, one not yet shipped, and an unknown line', async () => {
    const s = await setup();
    const already = await s.call(
      { order_id: 'ORD-1004-A', line_id: 'ORD-1004-A-1', reason_code: 'DAMAGED' },
      OPEN,
    );
    expect(already.text).toMatch(/^MB_INPUT_INVALID: Line ORD-1004-A-1 already has an open incident/);
    const early = await s.call(
      { order_id: 'ORD-1002-A', line_id: 'ORD-1002-A-1', reason_code: 'DAMAGED' },
      OPEN,
    );
    expect(early.text).toMatch(/^MB_INPUT_INVALID: .*not in a state that takes an incident/);
    const none = await s.call(
      { order_id: 'ORD-1001-A', line_id: 'ORD-1001-A-9', reason_code: 'DAMAGED' },
      OPEN,
    );
    expect(none.text).toMatch(/^MB_NOT_FOUND/);
    expect(s.elicitations).toHaveLength(0);
    expect(puts(s.fake)).toHaveLength(0);
  });

  it('declined: nothing sent', async () => {
    const s = await setup({ answer: { action: 'decline' } });
    const r = await s.call({ order_id: 'ORD-1001-A', line_id: 'ORD-1001-A-1', reason_code: 'DAMAGED' }, OPEN);
    expect(r.structured?.['status']).toBe('declined');
    expect(puts(s.fake)).toHaveLength(0);
  });

  it('outcomes: 400 is an error, 504 is unknown, each sent once', async () => {
    const a = await setup({ fake: { writeStatus: 400 } });
    const ra = await a.call(
      { order_id: 'ORD-1001-A', line_id: 'ORD-1001-A-1', reason_code: 'DAMAGED' },
      OPEN,
    );
    expect(ra.text).toMatch(/^MB_UPSTREAM_REJECTED/);
    expect(puts(a.fake)).toHaveLength(1);
    const b = await setup({ fake: { writeStatus: 504 } });
    const rb = await b.call(
      { order_id: 'ORD-1001-A', line_id: 'ORD-1001-A-1', reason_code: 'DAMAGED' },
      OPEN,
    );
    expect(rb.text).toMatch(/^MB_WRITE_OUTCOME_UNKNOWN/);
    expect(puts(b.fake)).toHaveLength(1);
  });

  it('keeps a shop outside the grant invisible', async () => {
    const s = await setup();
    // the seller key belongs to shop 2001: an order of shop 2002 is not found
    const r = await s.call(
      { connection: 'seller', order_id: 'ORD-1001-B', line_id: 'ORD-1001-B-1', reason_code: 'DAMAGED' },
      OPEN,
    );
    expect(r.text).toMatch(/^MB_NOT_FOUND/);
    expect(puts(s.fake)).toHaveLength(0);
  });
});

describe('close_order_incident', () => {
  it('closes an open incident with an INCIDENT_CLOSE reason', async () => {
    const s = await setup();
    const r = await s.call(
      { order_id: 'ORD-1004-A', line_id: 'ORD-1004-A-1', reason_code: 'RESOLVED' },
      CLOSE,
    );
    expect(r.structured?.['status'], r.text).toBe('done');
    const message = String(s.elicitations[0]?.['message']);
    expect(message).toContain('Line state: "INCIDENT_OPEN" -> "INCIDENT_CLOSED"');
    expect(message).toContain('Reason: "Issue resolved with the customer"');
    expect(puts(s.fake)[0]?.path).toBe('/orders/ORD-1004-A/lines/ORD-1004-A-1/close_incident');
    expect(s.fake.writes[0]?.body).toEqual({ reason_code: 'RESOLVED' });
    expect(r.text).toContain('INCIDENT_CLOSED');
  });

  it('refuses a line without an open incident and an INCIDENT_OPEN reason', async () => {
    const s = await setup();
    const a = await s.call(
      { order_id: 'ORD-1001-A', line_id: 'ORD-1001-A-1', reason_code: 'RESOLVED' },
      CLOSE,
    );
    expect(a.text).toMatch(/^MB_INPUT_INVALID: Line ORD-1001-A-1 has no open incident/);
    const b = await s.call(
      { order_id: 'ORD-1004-A', line_id: 'ORD-1004-A-1', reason_code: 'DAMAGED' },
      CLOSE,
    );
    expect(b.text).toMatch(/^MB_INPUT_INVALID: The reason code is not an INCIDENT_CLOSE reason/);
    expect(puts(s.fake)).toHaveLength(0);
  });
});
