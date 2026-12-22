// SPDX-License-Identifier: Apache-2.0
/** @jsxImportSource hono/jsx */
// Quota screens (ADR-0028): the quota form of a workspace and of a grant, and the usage page of a workspace. Numbers,
// ids and the names admins typed only.
import type { Child } from 'hono/jsx';
import { renderPage } from '../auth-pages.tsx';
import {
  Button,
  DataTable,
  Form,
  Layout,
  type LayoutUser,
  PageHeader,
  TextField,
  Time,
} from '../components.tsx';
import type { FlashMessage } from '../flash.ts';
import { localHref } from '../href.ts';

export interface QuotaValues {
  readonly callsPerDay?: number | 'unlimited' | undefined;
  readonly callsPerMonth?: number | 'unlimited' | undefined;
  readonly upstreamPerDay?: number | 'unlimited' | undefined;
  readonly upstreamPerMonth?: number | 'unlimited' | undefined;
}

export const QUOTA_LABELS: Readonly<Record<keyof QuotaValues, string>> = {
  callsPerDay: 'Tool calls per day',
  callsPerMonth: 'Tool calls per month',
  upstreamPerDay: 'Mirakl requests per day',
  upstreamPerMonth: 'Mirakl requests per month',
};

/** `grant`: the values are one person's override of the workspace's defaults. */
export function QuotaForm(props: {
  readonly action: string;
  readonly csrf: string;
  readonly values: QuotaValues | undefined;
  readonly grant?: { readonly defaults: QuotaValues | undefined } | undefined;
}): Child {
  const hint = (field: keyof QuotaValues): string => {
    if (props.grant === undefined) return 'Leave empty for no quota.';
    const own = props.grant.defaults?.[field];
    return `Leave empty to use the workspace's (${own === undefined ? 'no quota' : own}), or write unlimited.`;
  };
  return (
    <section aria-label="Quotas">
      <h2>Quotas</h2>
      <p class="hint">
        {props.grant === undefined
          ? 'What each person may use of this workspace. A person can be given their own on their access page.'
          : 'What this person may use of this workspace.'}{' '}
        Days and months are UTC. Counting starts when a quota is first set.
      </p>
      <Form action={props.action} csrf={props.csrf} label="Set quotas">
        {(Object.keys(QUOTA_LABELS) as (keyof QuotaValues)[]).map((field) => (
          <TextField
            name={field}
            label={QUOTA_LABELS[field]}
            maxlength={10}
            value={props.values?.[field]}
            hint={hint(field)}
          />
        ))}
        <Button>Save quotas</Button>
      </Form>
    </section>
  );
}

export interface UsageRow {
  readonly grantId: string;
  readonly person: string;
  readonly quotas: QuotaValues;
  readonly usage?:
    | {
        readonly callsDay: number;
        readonly callsMonth: number;
        readonly upstreamDay: number;
        readonly upstreamMonth: number;
      }
    | undefined;
}

export interface QuotaUsageProps {
  readonly user: LayoutUser;
  readonly flash?: FlashMessage | null;
  readonly workspace: { readonly id: string; readonly name: string };
  readonly rows: readonly UsageRow[];
  readonly next: string | null;
  readonly dayResetsAt: number;
  readonly monthResetsAt: number;
}

export function QuotaUsagePage(props: QuotaUsageProps): Child {
  const back = `/admin/workspaces/${props.workspace.id}`;
  const cell = (r: UsageRow, used: keyof NonNullable<UsageRow['usage']>, limit: keyof QuotaValues) =>
    r.usage === undefined
      ? 'not counted'
      : r.quotas[limit] === undefined
        ? String(r.usage[used])
        : `${r.usage[used]} of ${r.quotas[limit]}`;
  return (
    <Layout title="Quota usage" user={props.user} current="/admin/workspaces" flash={props.flash}>
      <PageHeader title={`Quota usage of ${props.workspace.name}`} />
      <p>
        <a href={localHref(back)}>Back to the workspace</a>
      </p>
      <p>
        Today's counts start again at <Time at={props.dayResetsAt} />, this month's at{' '}
        <Time at={props.monthResetsAt} />. Only people with a quota are counted.
      </p>
      <DataTable
        caption="Usage"
        rows={props.rows}
        next={props.next}
        empty="Nobody has access yet."
        columns={[
          {
            header: 'Person',
            cell: (r) => <a href={localHref(`${back}/grants/${r.grantId}`)}>{r.person}</a>,
          },
          { header: 'Calls today', cell: (r) => cell(r, 'callsDay', 'callsPerDay') },
          { header: 'Calls this month', cell: (r) => cell(r, 'callsMonth', 'callsPerMonth') },
          { header: 'Mirakl requests today', cell: (r) => cell(r, 'upstreamDay', 'upstreamPerDay') },
          { header: 'Mirakl requests this month', cell: (r) => cell(r, 'upstreamMonth', 'upstreamPerMonth') },
        ]}
      />
    </Layout>
  );
}

export const quotaPages = {
  usage: (p: QuotaUsageProps): string => renderPage(<QuotaUsagePage {...p} />),
} as const;
