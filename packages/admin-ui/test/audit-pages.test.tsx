// SPDX-License-Identifier: Apache-2.0
/** @jsxImportSource hono/jsx */
import { describe, expect, it } from 'vitest';
import { type AuditRowView, auditPages, type UsageGroupView } from '../src/index.ts';
import { expectNoInline, HOSTILE } from './helpers.tsx';

const user = { name: HOSTILE, role: 'admin' as const, csrf: 'tok"en' };
const named = { id: `usr_${HOSTILE}`, name: HOSTILE.repeat(5) };
const row: AuditRowView = {
  seq: 1,
  at: 1_800_000_000_000,
  kind: 'tool',
  action: HOSTILE,
  outcome: 'error',
  user: named,
  workspace: { id: 'wsp_abc', name: HOSTILE },
  target: { id: HOSTILE },
  argNames: [HOSTILE, 'limit'],
  errorCode: HOSTILE,
  upstreamRequests: 2,
  durationMs: 40,
  passThrough: true,
};
const group = (who: UsageGroupView['who']): UsageGroupView => ({
  who,
  calls: 1234567,
  upstreamRequests: 2,
  errors: 1,
  refused: 0,
  avgDurationMs: 12,
});
const filters = Object.fromEntries(
  ['kind', 'action', 'outcome', 'user', 'workspace', 'error', 'range', 'from', 'to'].map((k) => [k, HOSTILE]),
);

describe('audit pages', () => {
  const base = {
    user,
    filters,
    errors: { action: HOSTILE },
    rows: [row],
    next: `a"b<c`,
    truncated: true,
    scanCap: 2000,
    period: { from: 1_700_000_000_000, to: 1_800_000_000_000 },
    exportCap: 50_000,
  };
  const pages = {
    audit: auditPages.audit({ ...base, errors: {} }),
    auditRefused: auditPages.audit({ ...base, rows: [] }),
    auditEmpty: auditPages.audit({ ...base, errors: {}, rows: [], next: undefined, truncated: false }),
    auditEmptyTruncated: auditPages.audit({ ...base, errors: {}, rows: [] }),
    usage: auditPages.usage({
      user,
      period: HOSTILE,
      range: base.period,
      totals: group(null),
      byWorkspace: {
        rows: [group(named), group(null)],
        others: { calls: 5, upstreamRequests: 1, errors: 0, refused: 0 },
      },
      byTool: { rows: [group({ id: HOSTILE })] },
      byUser: { rows: [group(named)] },
      scanned: 10_000,
      capped: true,
      top: 10,
    }),
    usageEmpty: auditPages.usage({
      user,
      period: '7d',
      range: base.period,
      totals: { calls: 0, upstreamRequests: 0, errors: 0, refused: 0 },
      byWorkspace: { rows: [] },
      byTool: { rows: [] },
      byUser: { rows: [] },
      scanned: 0,
      capped: false,
      top: 10,
    }),
  };

  it('escape every hostile string and carry nothing inline', () => {
    for (const [name, html] of Object.entries(pages)) {
      expect(() => expectNoInline(html), name).not.toThrow();
      expect(html, name).not.toContain('<script>alert');
      expect(html, name).not.toContain('<img src=x');
    }
    expect(pages.audit).toContain('&lt;script&gt;');
  });

  it('cap long names, show names for ids and put the export behind a POST form with the token', () => {
    expect(pages.audit).not.toContain(HOSTILE.repeat(5));
    expect(pages.audit).toMatch(/<form method="post" action="\/admin\/audit\.csv"/);
    expect(pages.audit).toContain('name="_csrf" value="tok&quot;en"');
    expect(pages.audit).not.toContain('href="/admin/audit.csv');
  });

  it('shows a way on when a page is empty but there is more to look at, and no table or export on errors', () => {
    expect(pages.auditEmptyTruncated).toContain('rel="next"');
    expect(pages.auditEmpty).toContain('Nothing matches in this period.');
    expect(pages.auditRefused).not.toContain('<table');
    expect(pages.auditRefused).not.toContain('/admin/audit.csv');
  });

  it('formats usage figures and says what is left out', () => {
    expect(pages.usage).toContain('1,234,567');
    expect(pages.usage).toContain('<em>Others</em>');
    expect(pages.usage).toContain('cover the newest');
    expect(pages.usageEmpty).not.toContain('<table');
  });
});
