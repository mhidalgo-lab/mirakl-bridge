// SPDX-License-Identifier: Apache-2.0
/** @jsxImportSource hono/jsx */
// The audit viewer and the usage statistics (P4-05). Both only show what the audit holds: our own tool, action and
// error-code names, ids, argument NAMES, counts and times. Nothing upstream (Mirakl text) can reach these pages: every
// field of the view models below is a number, one of our fixed words, an id, or a display name of one of our own
// records (a person, a workspace), which is escaped and length-capped like everything else.
import type { Child } from 'hono/jsx';
import type { JSX } from 'hono/jsx/jsx-runtime';
import { renderPage } from '../auth-pages.tsx';
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  Facts,
  Form,
  Layout,
  type LayoutUser,
  LinkButton,
  localHref,
  nextHref,
  PageHeader,
  Pager,
  QueryForm,
  SelectField,
  TextField,
  Time,
} from '../components.tsx';
import type { FlashMessage } from '../flash.ts';

const NAME_CAP = 60;
const clip = (s: string, max = NAME_CAP): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** The filters of the viewer exactly as the form shows them (strings, already validated by the route). */
export interface AuditFilterValues {
  readonly kind?: string | undefined;
  readonly action?: string | undefined;
  readonly outcome?: string | undefined;
  readonly user?: string | undefined;
  readonly workspace?: string | undefined;
  readonly error?: string | undefined;
  readonly range?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}
export type AuditFilterErrors = Partial<Record<keyof AuditFilterValues, string>>;

export const AUDIT_RANGES = [
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
] as const;
export const USAGE_PERIODS = AUDIT_RANGES.slice(0, 3);

/** An id with the name it resolved to (when it did). */
export interface NamedId {
  readonly id: string;
  readonly name?: string | undefined;
}

export interface AuditRowView {
  readonly seq: number;
  readonly at: number;
  readonly kind: 'tool' | 'admin' | 'auth' | 'write';
  readonly action: string;
  readonly outcome: 'ok' | 'error' | 'refused' | 'unknown';
  readonly user?: NamedId | undefined;
  readonly workspace?: NamedId | undefined;
  readonly target?: NamedId | undefined;
  readonly argNames: readonly string[];
  readonly errorCode?: string | undefined;
  readonly upstreamRequests?: number | undefined;
  readonly durationMs?: number | undefined;
  readonly passThrough: boolean;
}

export interface AuditPageProps {
  readonly user: LayoutUser;
  readonly filters: AuditFilterValues;
  readonly errors: AuditFilterErrors;
  readonly rows: readonly AuditRowView[];
  /** Cursor for the next page, when there is one. */
  readonly next?: string | undefined;
  /** The page stopped at the scan limit (it may be short although there is more). */
  readonly truncated: boolean;
  readonly scanCap: number;
  /** The period shown, `from <= at < to`, for the caption. */
  readonly period: { readonly from: number; readonly to: number };
  readonly exportCap: number;
  readonly flash?: FlashMessage | null | undefined;
}

const KEYS = ['kind', 'action', 'outcome', 'user', 'workspace', 'error', 'range', 'from', 'to'] as const;

/** The filters as a query (only the non-empty ones), for links and the hidden fields of the export form. */
export function auditQuery(f: AuditFilterValues): Record<string, string | undefined> {
  const q: Record<string, string | undefined> = {};
  for (const k of KEYS) {
    const v = f[k];
    if (v !== undefined && v !== '' && !(k === 'range' && v === '7d')) q[k] = v;
  }
  return q;
}

function filterHref(f: AuditFilterValues, patch: Partial<AuditFilterValues>): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(auditQuery({ ...f, ...patch }))) if (v !== undefined) params.set(k, v);
  const s = params.toString();
  return localHref(s === '' ? '/admin/audit' : `/admin/audit?${s}`);
}

const TONE = { ok: 'ok', error: 'error', refused: 'muted', unknown: 'info' } as const;

function Who(props: { readonly who: NamedId | undefined; readonly href?: string | undefined }): Child {
  const who = props.who;
  if (who === undefined) return <span class="muted">-</span>;
  const label = who.name === undefined ? null : <span>{clip(who.name)} </span>;
  const id = <code>{clip(who.id, 40)}</code>;
  return props.href === undefined ? (
    <>
      {label}
      {id}
    </>
  ) : (
    <a href={localHref(props.href)}>
      {label}
      {id}
    </a>
  );
}

function Details(props: { readonly row: AuditRowView }): Child {
  const r = props.row;
  const parts: string[] = [];
  if (r.errorCode !== undefined) parts.push(`code ${r.errorCode}`);
  if (r.upstreamRequests !== undefined) parts.push(`${r.upstreamRequests} upstream`);
  if (r.durationMs !== undefined) parts.push(`${r.durationMs} ms`);
  if (r.passThrough) parts.push('pass-through');
  return (
    <>
      {parts.length > 0 ? <span>{parts.join(', ')}</span> : null}
      {r.argNames.length > 0 ? <p class="hint">Arguments given: {r.argNames.join(', ')}</p> : null}
    </>
  );
}

export function AuditPage(props: AuditPageProps): JSX.Element {
  const f = props.filters;
  const q = auditQuery(f);
  const hasErrors = Object.keys(props.errors).length > 0;
  return (
    <Layout title="Audit" user={props.user} current="/admin/audit" flash={props.flash}>
      <PageHeader
        title="Audit"
        lead="Who did what: tool calls, administration and refused requests. Names, ids and counts only: never an argument value or anything from Mirakl."
        actions={
          <LinkButton href="/admin/usage" variant="secondary">
            Usage statistics
          </LinkButton>
        }
      />
      <QueryForm action="/admin/audit" label="Filter the audit">
        <SelectField
          name="range"
          label="Period"
          value={f.range ?? '7d'}
          error={props.errors.range}
          options={AUDIT_RANGES}
        />
        <TextField
          name="from"
          label="From (UTC date)"
          hint="YYYY-MM-DD. With a date, the period above is ignored."
          value={f.from}
          error={props.errors.from}
          maxlength={10}
        />
        <TextField
          name="to"
          label="To (UTC date, inclusive)"
          hint="YYYY-MM-DD."
          value={f.to}
          error={props.errors.to}
          maxlength={10}
        />
        <SelectField
          name="kind"
          label="Kind"
          value={f.kind ?? ''}
          error={props.errors.kind}
          options={[
            { value: '', label: 'Any' },
            { value: 'tool', label: 'Tool calls' },
            { value: 'admin', label: 'Administration' },
            { value: 'auth', label: 'Authentication' },
            { value: 'write', label: 'Writes' },
          ]}
        />
        <SelectField
          name="outcome"
          label="Outcome"
          value={f.outcome ?? ''}
          error={props.errors.outcome}
          options={[
            { value: '', label: 'Any' },
            { value: 'ok', label: 'ok' },
            { value: 'error', label: 'error' },
            { value: 'refused', label: 'refused' },
            { value: 'unknown', label: 'unknown' },
          ]}
        />
        <TextField
          name="action"
          label="Action"
          hint="Exact tool or action name, such as list_orders or grant.create."
          value={f.action}
          error={props.errors.action}
          maxlength={64}
        />
        <TextField
          name="user"
          label="Person id"
          hint="usr_..."
          value={f.user}
          error={props.errors.user}
          maxlength={64}
        />
        <TextField
          name="workspace"
          label="Workspace id"
          hint="wsp_..."
          value={f.workspace}
          error={props.errors.workspace}
          maxlength={64}
        />
        <TextField
          name="error"
          label="Error code"
          hint="Such as MB_RATE_LIMITED."
          value={f.error}
          error={props.errors.error}
          maxlength={64}
        />
        <div class="field">
          <Button>Filter</Button>{' '}
          <LinkButton href="/admin/audit" variant="secondary">
            Reset
          </LinkButton>
        </div>
      </QueryForm>
      {hasErrors ? null : (
        <>
          <p class="hint">
            Showing <Time at={props.period.from} /> to <Time at={props.period.to} />, newest first. A filter
            looks at up to {props.scanCap} entries per page; when it reaches that it says so and Next page
            carries on.
          </p>
          {props.truncated ? (
            <p role="status" class="hint">
              This page reached the scan limit of {props.scanCap} entries before it was full. Use Next page to
              keep looking, or narrow the period.
            </p>
          ) : null}
          <DataTable
            caption="Audit entries"
            rows={props.rows}
            next={nextHref('/admin/audit', q, props.next)}
            empty={
              <>
                <p>
                  {props.truncated
                    ? 'Nothing found yet in the entries looked at.'
                    : 'Nothing matches in this period.'}
                </p>
                <Pager label="Audit entries pages" next={nextHref('/admin/audit', q, props.next)} />
              </>
            }
            columns={[
              { header: 'Time', cell: (r) => <Time at={r.at} /> },
              { header: 'Kind', cell: (r) => r.kind },
              {
                header: 'Action',
                cell: (r) => <a href={filterHref(f, { action: r.action })}>{clip(r.action, 64)}</a>,
              },
              { header: 'Outcome', cell: (r) => <Badge tone={TONE[r.outcome]}>{r.outcome}</Badge> },
              {
                header: 'Person',
                cell: (r) => (
                  <Who
                    who={r.user}
                    href={r.user === undefined ? undefined : filterHref(f, { user: r.user.id })}
                  />
                ),
              },
              {
                header: 'Workspace',
                cell: (r) => (
                  <Who
                    who={r.workspace}
                    href={
                      r.workspace === undefined ? undefined : filterHref(f, { workspace: r.workspace.id })
                    }
                  />
                ),
              },
              { header: 'Target', cell: (r) => <Who who={r.target} /> },
              { header: 'Details', cell: (r) => <Details row={r} /> },
            ]}
          />
          <section aria-labelledby="export-h">
            <h2 id="export-h">Export</h2>
            <p class="hint">
              Downloads the rows these filters select as a CSV file, at most {props.exportCap}. Exporting is
              recorded in the audit log.
            </p>
            <Form action="/admin/audit.csv" csrf={props.user.csrf} label="Export the audit as CSV">
              {Object.entries(q).map(([k, v]) => (
                <input type="hidden" name={k} value={v ?? ''} />
              ))}
              <Button variant="secondary">Export CSV</Button>
            </Form>
          </section>
        </>
      )}
    </Layout>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------------------------------------------

export interface UsageGroupView {
  /** What to show: a name or tool name, or null for calls without one. */
  readonly who: NamedId | null;
  readonly calls: number;
  readonly upstreamRequests: number;
  readonly errors: number;
  readonly refused: number;
  readonly avgDurationMs?: number | undefined;
}
export interface UsageTable {
  readonly rows: readonly UsageGroupView[];
  /** What the groups not listed add up to; absent when every group is listed. */
  readonly others?: Omit<UsageGroupView, 'who' | 'avgDurationMs'> | undefined;
}
export interface UsagePageProps {
  readonly user: LayoutUser;
  readonly period: string;
  readonly range: { readonly from: number; readonly to: number };
  readonly totals: Omit<UsageGroupView, 'who'>;
  readonly byWorkspace: UsageTable;
  readonly byTool: UsageTable;
  readonly byUser: UsageTable;
  readonly scanned: number;
  readonly capped: boolean;
  readonly top: number;
  readonly flash?: FlashMessage | null | undefined;
}

const num = (n: number): string => n.toLocaleString('en-US');

function UsageSection(props: {
  readonly id: string;
  readonly title: string;
  readonly noun: string;
  readonly table: UsageTable;
  readonly kind: 'workspace' | 'tool' | 'user';
  readonly top: number;
}): JSX.Element {
  type Row = UsageGroupView & { readonly other?: true };
  const rows: Row[] = [...props.table.rows];
  if (props.table.others !== undefined) rows.push({ ...props.table.others, who: null, other: true });
  const label = (r: Row): Child => {
    if (r.other === true) return <em>Others</em>;
    if (r.who === null) return <em>{props.kind === 'tool' ? '(unknown)' : '(none)'}</em>;
    if (props.kind === 'tool') return <code>{clip(r.who.id, 64)}</code>;
    const q = new URLSearchParams({ kind: 'tool', [props.kind === 'user' ? 'user' : 'workspace']: r.who.id });
    return <Who who={r.who} href={`/admin/audit?${q.toString()}`} />;
  };
  return (
    <section aria-labelledby={props.id}>
      <h2 id={props.id}>{props.title}</h2>
      <DataTable
        caption={`Usage per ${props.noun}`}
        rows={rows}
        empty={<p>No tool calls in this period.</p>}
        columns={[
          { header: props.noun.charAt(0).toUpperCase() + props.noun.slice(1), cell: label },
          { header: 'Calls', cell: (r) => num(r.calls) },
          { header: 'Upstream requests', cell: (r) => num(r.upstreamRequests) },
          { header: 'Errors', cell: (r) => num(r.errors) },
          { header: 'Refused', cell: (r) => num(r.refused) },
          { header: 'Mean ms', cell: (r) => (r.avgDurationMs === undefined ? '-' : num(r.avgDurationMs)) },
        ]}
      />
      {props.table.others !== undefined ? (
        <p class="hint">The busiest {props.top} are listed; the rest are added up as Others.</p>
      ) : null}
    </section>
  );
}

export function UsagePage(props: UsagePageProps): JSX.Element {
  const t = props.totals;
  return (
    <Layout title="Usage" user={props.user} current="/admin/usage" flash={props.flash}>
      <PageHeader
        title="Usage"
        lead="Tool calls and the requests they made to Mirakl, from the audit log."
        actions={
          <LinkButton href="/admin/audit" variant="secondary">
            Audit
          </LinkButton>
        }
      />
      <QueryForm action="/admin/usage" label="Choose the period">
        <SelectField name="period" label="Period" value={props.period} options={USAGE_PERIODS} />
        <div class="field">
          <Button>Show</Button>
        </div>
      </QueryForm>
      <p class="hint">
        <Time at={props.range.from} /> to <Time at={props.range.to} />.
      </p>
      {props.capped ? (
        <p role="status" class="flash flash-info">
          This period holds more than {num(props.scanned)} audit entries. The figures cover the newest{' '}
          {num(props.scanned)} of them. Choose a shorter period for exact figures.
        </p>
      ) : null}
      <Facts
        items={[
          ['Tool calls', num(t.calls)],
          ['Upstream requests', num(t.upstreamRequests)],
          ['Errors', num(t.errors)],
          ['Refused', num(t.refused)],
          ['Mean duration', t.avgDurationMs === undefined ? '-' : `${num(t.avgDurationMs)} ms`],
        ]}
      />
      {t.calls === 0 ? (
        <EmptyState>No tool calls in this period.</EmptyState>
      ) : (
        <>
          <UsageSection
            id="by-ws"
            title="Per workspace"
            noun="workspace"
            kind="workspace"
            table={props.byWorkspace}
            top={props.top}
          />
          <UsageSection
            id="by-tool"
            title="Per tool"
            noun="tool"
            kind="tool"
            table={props.byTool}
            top={props.top}
          />
          <UsageSection
            id="by-user"
            title="Per person"
            noun="person"
            kind="user"
            table={props.byUser}
            top={props.top}
          />
        </>
      )}
    </Layout>
  );
}

export const auditPages = {
  audit: (p: AuditPageProps): string => renderPage(<AuditPage {...p} />),
  usage: (p: UsagePageProps): string => renderPage(<UsagePage {...p} />),
};
