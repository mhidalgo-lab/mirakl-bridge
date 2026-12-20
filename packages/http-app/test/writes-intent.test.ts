// SPDX-License-Identifier: Apache-2.0
// The intent row of a write fails closed (ADR-0024): when the audit insert of the claim fails, the claim does not
// happen and nothing is sent. SQLite only: it plants a trigger through the driver.
import { createSqlStorage } from '@mirakl-bridge/storage';
import { openSqliteDriver } from '@mirakl-bridge/storage-sqlite';
import { expect, it } from 'vitest';
import { WRITES_ON } from './helpers.ts';
import { ADA, panel } from './panel-harness.ts';

const TOOL = 'confirm_order_shipment';
const ORDER = { order_id: 'ORD-1002-A' };

it('sends nothing when the intent row cannot be written, and keeps the approval for a retry', async () => {
  const driver = openSqliteDriver(':memory:');
  const storage = createSqlStorage(driver);
  const p = await panel({ config: { writes: WRITES_ON }, storage });
  const s = await p.seed({ email: 'ada@example.com', writes: true });
  const ada = p.browser();
  await ada.signIn('oidc', ADA);
  const call = async (args: Record<string, unknown>) => {
    const client = await p.connect(s, 'legacy');
    const r = (await client.callTool({ name: TOOL, arguments: args })) as {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content: Array<{ text?: string }>;
    };
    return {
      isError: r.isError === true,
      structured: r.structuredContent,
      text: r.content.map((c) => c.text).join(''),
    };
  };
  const sent = () => p.fake.requests.filter((r) => r.method !== 'GET').length;

  const id = String((await call(ORDER)).structured?.['approvalId']);
  const csrf =
    /name="_csrf" value="([^"]+)"/.exec((await ada.fetch(`/account/approvals/${id}`)).text)?.[1] ?? '';
  const approved = await ada.fetch(`/account/approvals/${id}`, {
    method: 'POST',
    form: { _csrf: csrf, decision: 'approve' },
  });
  expect(approved.status).toBe(303);

  await driver.run({
    sql: `CREATE TRIGGER audit_down BEFORE INSERT ON audit WHEN NEW.action = 'write.intent' BEGIN SELECT RAISE(ABORT, 'audit is down'); END`,
  });
  const failed = await call({ ...ORDER, approval_id: id }).catch((e: Error) => ({
    isError: true,
    text: e.message,
  }));
  expect(failed.isError).toBe(true);
  expect(sent()).toBe(0);
  expect((await storage.pendingWrites.get(id, { userId: s.userId }))?.status).toBe('approved');
  const rows = await storage.audit.search({ from: 0, to: p.clock.now() + 1, kind: 'write', limit: 50 });
  expect(rows.items.some((r) => r.action === 'write.intent')).toBe(false);

  await driver.run({ sql: 'DROP TRIGGER audit_down' });
  const ok = await call({ ...ORDER, approval_id: id });
  expect(ok.structured?.['status'], ok.text).toBe('done');
  expect(sent()).toBe(1);
});
