// SPDX-License-Identifier: Apache-2.0
// Panel screens: audit viewer, CSV export and usage statistics (ADR-0022, P4-05). Routes go behind the guards of
// `../middleware.ts`. Everything shown comes from the `audit` table, which holds names, ids, argument names and counts
// only (docs/security/logging.md): no upstream text can reach these pages. The cost of every query is bounded in
// storage (`audit.search`, `audit.usage`): a time range is always applied and at most a fixed number of index entries
// is examined per call.
//
// Export is a POST (CSRF token, Origin check) and not a GET: it writes an audit row (`audit.export`) and can read tens
// of thousands of rows, and a GET that does either could be set off by any other site with a link, an image or a
// prefetch. The file is the response of the POST (a plain form, no script).
import {
  type AuditFilterErrors,
  type AuditFilterValues,
  type AuditRowView,
  auditPages,
  flashFromQuery,
  type NamedId,
  USAGE_PERIODS,
  type UsageGroupView,
  type UsageTable,
} from '@mirakl-bridge/admin-ui';
import {
  type AuditRecord,
  type AuditSearch,
  StorageError,
  type UsageGroup,
  type UsageReport,
} from '@mirakl-bridge/storage';
import type { Context, Hono } from 'hono';
import type { AppVariables } from '../../mcp.ts';
import { htmlResponse } from '../http.ts';
import type { PanelGuards, PanelKit } from '../middleware.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Rows on one page of the viewer. */
export const AUDIT_PAGE_SIZE = 50;
/** Index entries one page of the viewer may examine (see `audit.search`). */
export const AUDIT_SCAN_CAP = 2000;
/** Hard cap on rows of one CSV file. */
export const EXPORT_MAX_ROWS = 50_000;
/** Rows per storage call while exporting. */
const EXPORT_PAGE = 500;
/** Most storage calls of one export: with the scan cap this bounds the entries examined (150 x 2000 = 300,000). */
export const EXPORT_MAX_CALLS = 150;
/** Longest span the viewer accepts for a date range. */
const MAX_SPAN_DAYS = 400;
/** Groups listed per table of the usage page. */
export const USAGE_TOP = 10;

const RANGE_MS: Readonly<Record<string, number>> = {
  '24h': DAY,
  '7d': 7 * DAY,
  '30d': 30 * DAY,
  '90d': 90 * DAY,
};

/** Longest filter value read; a longer one is an error on its field, never silently ignored. */
const MAX_VALUE_LENGTH = 200;
const ID_RE = /^[a-z]{2,8}_[a-z0-9_]{1,64}$/;
const NAME_RE = /^[A-Za-z0-9_.()-]{1,64}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const KINDS = ['tool', 'admin', 'auth', 'write'] as const;
const OUTCOMES = ['ok', 'error', 'refused', 'unknown'] as const;

const MSG = {
  choice: 'Choose one of the listed values.',
  name: 'Use letters, digits, dots, dashes and underscores (up to 64).',
  id: 'Use an id such as usr_... or wsp_...',
  date: 'Use a date like 2026-12-31.',
  order: 'The "To" date is before the "From" date.',
  span: `Choose at most ${MAX_SPAN_DAYS} days.`,
  long: `Use at most ${MAX_VALUE_LENGTH} characters.`,
  future: 'The start cannot be in the future.',
} as const;

export interface ParsedFilters {
  readonly values: AuditFilterValues;
  readonly errors: AuditFilterErrors;
  /** Undefined when any filter is invalid. */
  readonly search?: Omit<AuditSearch, 'limit' | 'after' | 'scanCap'>;
}

const clean = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t === '' ? undefined : t;
};

function parseDate(s: string): number | undefined {
  const m = DATE_RE.exec(s);
  if (m === null) return undefined;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(t) && new Date(t).toISOString().startsWith(s) ? t : undefined;
}

/** Reads and validates the filters of the viewer and the export form. Pure: `now` is the request time. */
export function parseAuditFilters(get: (name: string) => unknown, now: number): ParsedFilters {
  const errors: Record<string, string> = {};
  const pick = (k: keyof AuditFilterValues): string | undefined => {
    const v = clean(get(k));
    if (v === undefined || v.length <= MAX_VALUE_LENGTH) return v;
    errors[k] = MSG.long;
    return v.slice(0, MAX_VALUE_LENGTH); // what the form shows again; the request is refused
  };
  const kind = pick('kind');
  const outcome = pick('outcome');
  const action = pick('action');
  const user = pick('user');
  const workspace = pick('workspace');
  const error = pick('error');
  const range = pick('range') ?? '7d';
  const from = pick('from');
  const to = pick('to');
  if (kind !== undefined && !(KINDS as readonly string[]).includes(kind)) errors['kind'] ??= MSG.choice;
  if (outcome !== undefined && !(OUTCOMES as readonly string[]).includes(outcome))
    errors['outcome'] ??= MSG.choice;
  if (action !== undefined && !NAME_RE.test(action)) errors['action'] ??= MSG.name;
  if (error !== undefined && !NAME_RE.test(error)) errors['error'] ??= MSG.name;
  if (user !== undefined && !ID_RE.test(user)) errors['user'] ??= MSG.id;
  if (workspace !== undefined && !ID_RE.test(workspace)) errors['workspace'] ??= MSG.id;
  if (RANGE_MS[range] === undefined) errors['range'] ??= MSG.choice;

  let start = now - (RANGE_MS[range] ?? RANGE_MS['7d'] ?? 0);
  let end = now + 1;
  if (from !== undefined || to !== undefined) {
    const f = from === undefined ? undefined : parseDate(from);
    const t = to === undefined ? undefined : parseDate(to);
    if (from !== undefined && f === undefined) errors['from'] ??= MSG.date;
    if (to !== undefined && t === undefined) errors['to'] ??= MSG.date;
    if (f !== undefined && f > now) errors['from'] ??= MSG.future;
    if (errors['from'] === undefined && errors['to'] === undefined) {
      if (t !== undefined) end = Math.min(end, t + DAY);
      start = f ?? end - 7 * DAY;
      if (start >= end) errors['to'] = MSG.order;
      else if (end - start > MAX_SPAN_DAYS * DAY) errors['to'] = MSG.span;
    }
  }
  const values: AuditFilterValues = { kind, action, outcome, user, workspace, error, range, from, to };
  if (Object.keys(errors).length > 0) return { values, errors };
  return {
    values,
    errors,
    search: {
      from: start,
      to: end,
      ...(kind === undefined ? {} : { kind: kind as AuditSearch['kind'] & string }),
      ...(action === undefined ? {} : { action }),
      ...(outcome === undefined ? {} : { outcome: outcome as AuditSearch['outcome'] & string }),
      ...(user === undefined ? {} : { userId: user }),
      ...(workspace === undefined ? {} : { workspaceId: workspace }),
      ...(error === undefined ? {} : { errorCode: error }),
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------------------------------------------

/**
 * One CSV cell. Text that a spreadsheet could read as a formula (it starts with `=`, `+`, `-`, `@`, a tab or a carriage
 * return) gets a leading `'`; text with a quote, comma, line break or edge space is quoted with doubled quotes.
 * Numbers are written as they are (they are whole and not negative); undefined is empty.
 */
export function csvCell(v: string | number | boolean | undefined): string {
  if (v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return v ? '1' : '0';
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export const CSV_HEADER = [
  'seq',
  'at',
  'kind',
  'action',
  'outcome',
  'user_id',
  'token_id',
  'workspace_id',
  'target_id',
  'arg_names',
  'error_code',
  'upstream_requests',
  'duration_ms',
  'request_id',
  'pass_through',
] as const;

export function csvRow(r: AuditRecord): string {
  return `${[
    r.seq,
    new Date(r.at).toISOString(),
    r.kind,
    r.action,
    r.outcome,
    r.userId,
    r.tokenId,
    r.workspaceId,
    r.targetId,
    r.argNames?.join(' '),
    r.errorCode,
    r.upstreamRequests,
    r.durationMs,
    r.requestId,
    r.passThrough,
  ]
    .map(csvCell)
    .join(',')}\r\n`;
}

/**
 * The CSV as a stream that reads one storage page at a time (nothing is held but the page): at most `EXPORT_MAX_ROWS`
 * rows and `EXPORT_MAX_CALLS` storage calls, so neither the rows written nor the index entries examined can grow with
 * the table. A file that stopped early ends with a `#` comment line that says why.
 */
export function auditCsvStream(
  search: (q: AuditSearch) => ReturnType<PanelKit['deps']['storage']['audit']['search']>,
  base: Omit<AuditSearch, 'limit' | 'after' | 'scanCap'>,
  limits: { maxRows: number; maxCalls: number } = { maxRows: EXPORT_MAX_ROWS, maxCalls: EXPORT_MAX_CALLS },
): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let after: string | undefined;
  let written = 0;
  let calls = 0;
  let started = false;
  let done = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (done) return;
      if (!started) {
        started = true;
        controller.enqueue(enc.encode(`${CSV_HEADER.join(',')}\r\n`));
        return;
      }
      const limit = Math.min(EXPORT_PAGE, limits.maxRows - written);
      const page = await search({
        ...base,
        limit,
        scanCap: AUDIT_SCAN_CAP,
        ...(after === undefined ? {} : { after }),
      });
      calls++;
      written += page.items.length;
      after = page.next;
      let chunk = page.items.map(csvRow).join('');
      if (after !== undefined && written >= limits.maxRows) {
        chunk += `# Stopped at ${limits.maxRows} rows. Narrow the filters or the period to export the rest.\r\n`;
        done = true;
      } else if (after !== undefined && calls >= limits.maxCalls) {
        chunk += '# Stopped at the scan limit. Narrow the filters or the period to export the rest.\r\n';
        done = true;
      } else if (after === undefined) done = true;
      if (chunk !== '') controller.enqueue(enc.encode(chunk));
      if (done) controller.close();
    },
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------------------------------------------

type Names = Awaited<ReturnType<PanelKit['deps']['storage']['directory']['names']>>;

const named = (id: string | undefined, names: ReadonlyMap<string, string>): NamedId | undefined =>
  id === undefined ? undefined : { id, ...(names.has(id) ? { name: names.get(id) as string } : {}) };

function rowView(r: AuditRecord, n: Names): AuditRowView {
  const target =
    r.targetId === undefined
      ? undefined
      : named(r.targetId, r.targetId.startsWith('usr_') ? n.users : n.workspaces);
  return {
    seq: r.seq,
    at: r.at,
    kind: r.kind,
    action: r.action,
    outcome: r.outcome,
    user: named(r.userId, n.users),
    workspace: named(r.workspaceId, n.workspaces),
    target,
    argNames: r.argNames ?? [],
    errorCode: r.errorCode,
    upstreamRequests: r.upstreamRequests,
    durationMs: r.durationMs,
    passThrough: r.passThrough === true,
  };
}

const ids = (xs: Iterable<string | null | undefined>, prefix?: string): string[] =>
  [
    ...new Set(
      [...xs].filter(
        (x): x is string => x !== undefined && x !== null && (prefix === undefined || x.startsWith(prefix)),
      ),
    ),
  ].slice(0, 200);

function usageTable(
  groups: readonly UsageGroup[],
  total: { calls: number; upstreamRequests: number; errors: number; refused: number },
  top: number,
  who: (key: string | null) => NamedId | null,
): UsageTable {
  const rows: UsageGroupView[] = groups.map((g) => ({
    who: who(g.key),
    calls: g.calls,
    upstreamRequests: g.upstreamRequests,
    errors: g.errors,
    refused: g.refused,
    avgDurationMs: g.avgDurationMs,
  }));
  if (groups.length < top) return { rows };
  const sum = (f: (g: UsageGroup) => number) => groups.reduce((a, g) => a + f(g), 0);
  const others = {
    calls: total.calls - sum((g) => g.calls),
    upstreamRequests: total.upstreamRequests - sum((g) => g.upstreamRequests),
    errors: total.errors - sum((g) => g.errors),
    refused: total.refused - sum((g) => g.refused),
  };
  return others.calls > 0 ? { rows, others } : { rows };
}

// ---------------------------------------------------------------------------------------------------------------

export function registerAuditScreens(
  app: Hono<{ Variables: AppVariables }>,
  kit: PanelKit,
  g: PanelGuards,
): void {
  const { storage, clock } = kit.deps;
  const userOf = (c: Context<{ Variables: AppVariables }>) => {
    const s = c.get('session');
    return { name: s.name, role: s.role, csrf: s.csrf };
  };

  app.get('/admin/audit', g.requireSession, g.requireRole('admin'), async (c) => {
    const url = new URL(c.req.url);
    const now = clock.now();
    const parsed = parseAuditFilters((k) => url.searchParams.get(k), now);
    const after = clean(url.searchParams.get('after'));
    const user = userOf(c);
    const flash = flashFromQuery(url.searchParams.get('flash'));
    const base = {
      user,
      filters: parsed.values,
      errors: parsed.errors,
      truncated: false,
      scanCap: AUDIT_SCAN_CAP,
      exportCap: EXPORT_MAX_ROWS,
      flash,
    };
    const period = { from: now - (RANGE_MS['7d'] ?? 0), to: now };
    if (parsed.search === undefined)
      return htmlResponse(auditPages.audit({ ...base, rows: [], period }), 400);
    let page: Awaited<ReturnType<typeof storage.audit.search>>;
    try {
      page = await storage.audit.search({
        ...parsed.search,
        limit: AUDIT_PAGE_SIZE,
        scanCap: AUDIT_SCAN_CAP,
        ...(after === undefined ? {} : { after }),
      });
    } catch (e) {
      if (e instanceof StorageError && e.code === 'invalid')
        return kit.errorPage(
          400,
          'Bad request',
          'That page link is not valid. Start again from the first page.',
        );
      throw e;
    }
    // One batched lookup for the whole page, not one per row.
    const names = await storage.directory.names({
      users: ids([...page.items.map((r) => r.userId), ...page.items.map((r) => r.targetId)], 'usr_'),
      workspaces: ids(
        [...page.items.map((r) => r.workspaceId), ...page.items.map((r) => r.targetId)],
        'wsp_',
      ),
    });
    return htmlResponse(
      auditPages.audit({
        ...base,
        rows: page.items.map((r) => rowView(r, names)),
        next: page.next,
        truncated: page.truncated,
        period: { from: parsed.search.from, to: Math.min(parsed.search.to, now) },
      }),
    );
  });

  app.post('/admin/audit.csv', g.requireSession, g.requireRole('admin'), g.requireCsrf, async (c) => {
    const form = await c.req.parseBody();
    const now = clock.now();
    const parsed = parseAuditFilters((k) => form[k], now);
    // The viewer's form again, with the errors beside the fields and no file.
    if (parsed.search === undefined)
      return htmlResponse(
        auditPages.audit({
          user: userOf(c),
          filters: parsed.values,
          errors: parsed.errors,
          truncated: false,
          scanCap: AUDIT_SCAN_CAP,
          exportCap: EXPORT_MAX_ROWS,
          flash: undefined,
          rows: [],
          period: { from: now - (RANGE_MS['7d'] ?? 0), to: now },
        }),
        400,
      );
    // Fail closed: no row, no file. (A failed append throws and the frame answers 500.)
    await storage.audit.append({
      at: now,
      kind: 'admin',
      action: 'audit.export',
      outcome: 'ok',
      userId: c.get('session').userId,
    });
    const stamp = new Date(now).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
    return new Response(
      auditCsvStream((q) => storage.audit.search(q), parsed.search),
      {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="audit-${stamp}.csv"`,
        },
      },
    );
  });

  app.get('/admin/usage', g.requireSession, g.requireRole('admin'), async (c) => {
    const url = new URL(c.req.url);
    const now = clock.now();
    const asked = clean(url.searchParams.get('period'));
    const period = USAGE_PERIODS.some((p) => p.value === asked) ? (asked as string) : '7d';
    const from = now - (RANGE_MS[period] ?? 0);
    const report: UsageReport = await storage.audit.usage({ from, to: now + 1, top: USAGE_TOP });
    const names = await storage.directory.names({
      users: ids(report.byUser.map((x) => x.key)),
      workspaces: ids(report.byWorkspace.map((x) => x.key)),
    });
    const who = (m: ReadonlyMap<string, string>) => (key: string | null) =>
      key === null ? null : (named(key, m) ?? null);
    const t = report.totals;
    return htmlResponse(
      auditPages.usage({
        user: userOf(c),
        period,
        range: { from, to: now },
        totals: {
          calls: t.calls,
          upstreamRequests: t.upstreamRequests,
          errors: t.errors,
          refused: t.refused,
          avgDurationMs: t.avgDurationMs,
        },
        byWorkspace: usageTable(report.byWorkspace, t, USAGE_TOP, who(names.workspaces)),
        byTool: usageTable(report.byTool, t, USAGE_TOP, (k) => (k === null ? null : { id: k })),
        byUser: usageTable(report.byUser, t, USAGE_TOP, who(names.users)),
        scanned: report.scanned,
        capped: report.capped,
        top: USAGE_TOP,
        flash: flashFromQuery(url.searchParams.get('flash')),
      }),
    );
  });
}
