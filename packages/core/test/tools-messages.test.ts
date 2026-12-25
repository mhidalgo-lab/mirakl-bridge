// SPDX-License-Identifier: Apache-2.0
// Message threads over the fake marketplace: filters, seek paging, reply-needed, scope, customer data and cost.
import { describe, expect, it } from 'vitest';
import { CORE_TOOLS } from '../src/index.ts';
import { type FakeMirakl, operatorConnection, sellerConnection } from './harness/index.ts';
import { connect } from './helpers.ts';

const T1 = 'a1f0c3e2-0001-4b7a-9c11-000000000001';
const T2 = 'a1f0c3e2-0002-4b7a-9c11-000000000002';
const T3 = 'a1f0c3e2-0003-4b7a-9c11-000000000003';

function expectWithinCost(fake: FakeMirakl, name: string): void {
  const tool = CORE_TOOLS.find((x) => x.name === name);
  expect(fake.apiRequests.length, name).toBeLessThanOrEqual(tool?.cost ?? 0);
}

const ids = (r: { structured: Record<string, unknown> | undefined }): string[] =>
  ((r.structured?.['items'] ?? []) as Array<{ thread_id: string }>).map((x) => x.thread_id);

describe('list_threads', () => {
  it('lists threads with seek paging and a bound cursor', async () => {
    const t = await connect();
    const first = await t.call('list_threads');
    expect(first.isError, first.text).toBe(false);
    expect(ids(first)).toEqual([T1, T2]);
    expect(t.fake.apiRequests[0]?.query.has('limit')).toBe(false);
    expectWithinCost(t.fake, 'list_threads');
    const cursor = first.structured?.['nextCursor'] as string;
    expect(cursor).toBeTypeOf('string');
    const second = await t.call('list_threads', { cursor });
    expect(ids(second)).toEqual([T3]);
    expect(t.fake.apiRequests.at(-1)?.query.get('page_token')).toBe('t2');
    expect(second.structured?.['nextCursor']).toBeUndefined();
    const other = await t.call('list_threads', { kind: 'offers', cursor });
    expect(other.isError).toBe(true);
  });

  it('filters by order, offer, kind and date', async () => {
    const t = await connect();
    const o = await t.call('list_threads', { order_id: 'ORD-1004-A' });
    expect(ids(o)).toEqual([T1]);
    const q = t.fake.apiRequests.at(-1)?.query;
    expect(q?.get('entity_type')).toBe('MMP_ORDER');
    expect(q?.get('entity_id')).toBe('ORD-1004-A');
    expect(ids(await t.call('list_threads', { offer_id: 3101 }))).toEqual([T2]);
    expect(ids(await t.call('list_threads', { kind: 'operator' }))).toEqual([T3]);
    expect(ids(await t.call('list_threads', { updated_from: '2026-12-02T00:00:00Z' }))).toEqual([T3]);
    const both = await t.call('list_threads', { order_id: 'X-1', offer_id: 1 });
    expect(both.isError).toBe(true);
    const clash = await t.call('list_threads', { order_id: 'X-1', kind: 'offers' });
    expect(clash.isError).toBe(true);
  });

  it('sends updated_from as a full date-time, the only form M11 takes', async () => {
    const t = await connect();
    for (const [given, sent] of [
      ['2026-12-02', '2026-12-02T00:00:00Z'],
      ['2026-12-02T10:30', '2026-12-02T10:30:00Z'],
      ['2026-12-02T10:30Z', '2026-12-02T10:30:00Z'],
      ['2026-12-02T10:30:00.5+0200', '2026-12-02T10:30:00.5+02:00'],
    ] as const) {
      const r = await t.call('list_threads', { updated_from: given });
      expect(r.isError, r.text).toBe(false);
      expect(t.fake.apiRequests.at(-1)?.query.get('updated_since')).toBe(sent);
    }
  });

  it('keeps threads awaiting a reply and says it filters the page', async () => {
    const t = await connect();
    const r = await t.call('list_threads', { needs_reply: true });
    expect(ids(r)).toEqual([T1]);
    expect(r.text).toContain('needs_reply was applied to this page');
    expect(
      ((r.structured?.['items'] ?? []) as Array<{ reply_needed_since: string }>)[0]?.reply_needed_since,
    ).toBe('2026-11-08T09:00:00Z');
  });

  it('shows a seller only its own shop threads', async () => {
    const t = await connect();
    const r = await t.call('list_threads', { connection: 'seller' });
    expect(ids(r)).toEqual([T1]);
  });

  it('hides the customer in the last sender unless customer data is on', async () => {
    const t = await connect();
    const r = await t.call('get_thread', { thread_id: T1 });
    expect(r.text).not.toContain('Robin Quill');
    expect(r.text).not.toContain('C-501');
    expect(r.text).toContain('customer');
  });
});

describe('get_thread', () => {
  it('returns messages and lists attachments without downloading', async () => {
    const t = await connect(undefined, [{ ...operatorConnection(), customerData: true }]);
    const r = await t.call('get_thread', { thread_id: T1 });
    expect(r.isError, r.text).toBe(false);
    expect(r.structured?.['messages']).toHaveLength(2);
    expect(r.structured?.['attachments']).toEqual([
      { message_id: 'msg-0001', name: 'rainfly-tear.jpg', size: 482113 },
    ]);
    expect(r.text).toContain('The rainfly has a tear');
    expect(t.fake.apiRequests.every((x) => !x.path.includes('attachment'))).toBe(true);
    expectWithinCost(t.fake, 'get_thread');
  });

  it('shows customer names when the connection allows customer data', async () => {
    const t = await connect(undefined, [{ ...operatorConnection(), customerData: true }]);
    const r = await t.call('get_thread', { thread_id: T1 });
    expect(r.text).toContain('Robin Quill');
    expect(r.text).toContain('C-501');
  });

  it('answers NotFound with a hint for an unknown thread, and refuses another shop to a seller', async () => {
    const t = await connect(undefined, [sellerConnection()]);
    const own = await t.call('get_thread', { thread_id: T1 });
    expect(own.isError, own.text).toBe(false);
    const other = await t.call('get_thread', { thread_id: T2 });
    expect(other.isError).toBe(true);
    expect(other.text).toContain('MB_NOT_FOUND');
    expect(other.text).toContain('list_threads');
  });

  it('validates the thread id before any request', async () => {
    const t = await connect();
    const r = await t.call('get_thread', { thread_id: '../orders' });
    expect(r.isError).toBe(true);
    expect(t.fake.apiRequests).toHaveLength(0);
  });
});
