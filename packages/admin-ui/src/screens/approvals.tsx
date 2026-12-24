// SPDX-License-Identifier: Apache-2.0
/** @jsxImportSource hono/jsx */
// The approval pages of opt-in writes (ADR-0024): a signed-in person sees exactly what an agent proposes to change and
// approves or declines that one attempt. Values come from the marketplace (or from the agent's own text), so they are
// rendered as escaped text only; a value that looks like an envelope tag is just characters here. Pages only render.
import { markHidden } from '@mirakl-bridge/core';
import type { JSX } from 'hono/jsx/jsx-runtime';
import { renderPage } from '../auth-pages.tsx';
import {
  Badge,
  Button,
  Checkbox,
  DataTable,
  Facts,
  Form,
  Layout,
  type LayoutUser,
  LinkButton,
  PageHeader,
  Time,
} from '../components.tsx';
import type { FlashMessage } from '../flash.ts';

interface Common {
  readonly user: LayoutUser;
  readonly flash?: FlashMessage | null | undefined;
}

/** The warning every approval carries while writes are unverified (ADR-0024). */
export const APPROVAL_EXPERIMENTAL =
  'Experimental: this write is unverified on a real Mirakl instance. Check the change carefully.';

/** Form field names. */
export const DECISION_FIELD = 'decision';
export const CONFIRM_PREFIX = 'confirm_';

export interface ApprovalChangeView {
  readonly label: string;
  readonly before?: string | number | boolean | null;
  readonly after?: string | number | boolean | null;
  /** `after` is text the person must read exactly (a message): shown whole, line breaks kept. */
  readonly verbatim?: boolean;
}

export type ApprovalState = 'pending' | 'approved' | 'declined' | 'executing' | 'done' | 'expired';

export interface ApprovalView {
  readonly id: string;
  readonly state: ApprovalState;
  readonly summary: string;
  readonly tool: string;
  readonly operation: string;
  readonly connection: string;
  readonly changes: readonly ApprovalChangeView[];
  readonly notes: readonly string[];
  readonly confirmations: readonly { readonly key: string; readonly title: string }[];
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly approvedVia?: 'client' | 'panel';
  /** Writes left today (grant, deployment); absent: no such limit. */
  readonly remaining?: { readonly grant?: number; readonly deployment?: number };
  /** The approve action is allowed: pending and not expired. */
  readonly decidable: boolean;
}

export interface ApprovalListItem {
  readonly id: string;
  readonly summary: string;
  readonly tool: string;
  readonly operation: string;
  readonly expiresAt: number;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u;

/**
 * Text for a person to read: control characters and characters a person cannot see become visible `<U+XXXX>` marks, so what
 * is approved is what is sent and nothing can reorder or hide what the person reads. `keepBreaks` keeps line breaks
 * and tabs (a message). Plain values are cut at `max` characters.
 */
export function visible(text: string, keepBreaks: boolean, max = Number.POSITIVE_INFINITY): string {
  const cut = text.length > max ? `${text.slice(0, max)}…` : text;
  let out = '';
  for (const ch of markHidden(cut)) {
    const isBreak = ch === '\n' || ch === '\t' || ch === '\r';
    if ((keepBreaks && isBreak) || !CONTROL.test(ch)) {
      out += ch === '\r' ? '\n' : ch;
    } else {
      out += `<U+${ch.codePointAt(0)?.toString(16).toUpperCase().padStart(4, '0')}>`;
    }
  }
  return out;
}

function Value(props: {
  readonly value: string | number | boolean | null | undefined;
  readonly verbatim?: boolean | undefined;
}): JSX.Element {
  const v = props.value;
  if (v === undefined) return <span class="muted">–</span>;
  if (v === null) return <span class="muted">(empty)</span>;
  if (typeof v !== 'string') return <code>{String(v)}</code>;
  if (props.verbatim === true) return <pre class="verbatim">{visible(v, true)}</pre>;
  return <code>{visible(v, false, 300)}</code>;
}

const STATE_TEXT: Readonly<Record<ApprovalState, readonly [string, 'ok' | 'info' | 'error' | 'muted']>> = {
  pending: ['waiting for your decision', 'info'],
  approved: ['approved, waiting for the agent to send it', 'ok'],
  declined: ['declined: nothing was sent', 'muted'],
  executing: ['approved and being sent', 'ok'],
  done: ['used: the agent has sent it', 'ok'],
  expired: ['expired: nothing was sent', 'muted'],
};

export function ApprovalsListPage(
  props: Common & { readonly items: readonly ApprovalListItem[] },
): JSX.Element {
  return (
    <Layout title="Approvals" user={props.user} current="/account/approvals" flash={props.flash}>
      <PageHeader
        title="Approvals"
        lead="Changes an AI client proposed in your name. Nothing is sent to the marketplace until you approve it."
      />
      <p class="notice">{APPROVAL_EXPERIMENTAL}</p>
      <DataTable
        caption="Waiting for your decision"
        rows={props.items}
        empty="Nothing is waiting for your approval."
        columns={[
          {
            header: 'Change',
            cell: (a: ApprovalListItem) => (
              <a href={`/account/approvals/${encodeURIComponent(a.id)}`}>{visible(a.summary, false, 120)}</a>
            ),
          },
          { header: 'Tool', cell: (a) => a.tool },
          { header: 'Operation', cell: (a) => a.operation },
          { header: 'Expires', cell: (a) => <Time at={a.expiresAt} /> },
        ]}
      />
    </Layout>
  );
}

export function ApprovalPage(props: Common & { readonly view: ApprovalView }): JSX.Element {
  const { view } = props;
  const [stateText, tone] = STATE_TEXT[view.state];
  const action = `/account/approvals/${encodeURIComponent(view.id)}`;
  const left = view.remaining;
  // An ended write keeps no preview (ADR-0024): there is nothing to show but what it was and how it ended.
  const removed = view.summary === '';
  return (
    <Layout title="Approve a change" user={props.user} current="/account/approvals" flash={props.flash}>
      <PageHeader
        title="Approve a change"
        lead={
          removed
            ? 'The details of this change were removed when it ended. The audit log keeps what happened to it.'
            : visible(view.summary, false, 300)
        }
        actions={
          <LinkButton href="/account/approvals" variant="secondary">
            All approvals
          </LinkButton>
        }
      />
      <p class="notice" role="note">
        {APPROVAL_EXPERIMENTAL}
      </p>
      <Facts
        items={[
          ['State', <Badge tone={tone}>{stateText}</Badge>],
          ['Tool', <code>{view.tool}</code>],
          ['Operation', <code>{view.operation}</code>],
          ['Connection', <code>{visible(view.connection, false, 60)}</code>],
          ['Expires', <Time at={view.expiresAt} />],
          ...(left === undefined
            ? []
            : ([
                [
                  'Approvals left today',
                  [
                    left.grant === undefined ? null : `${left.grant} for this workspace access`,
                    left.deployment === undefined ? null : `${left.deployment} on this server`,
                  ]
                    .filter((x) => x !== null)
                    .join(', '),
                ],
              ] as const)),
          ...(view.approvedVia === undefined ? [] : ([['Approved in', view.approvedVia]] as const)),
        ]}
      />
      {removed ? null : (
        <section aria-labelledby="changes-h">
          <h2 id="changes-h">What will change</h2>
          <section class="table-wrap" aria-label="Changes" tabindex={0}>
            <table>
              <caption>Changes</caption>
              <thead>
                <tr>
                  <th scope="col">Change</th>
                  <th scope="col">Before</th>
                  <th scope="col">After</th>
                </tr>
              </thead>
              <tbody>
                {view.changes.map((c) => (
                  <tr>
                    <th scope="row">{visible(c.label, false, 200)}</th>
                    <td>
                      <Value value={c.before} />
                    </td>
                    <td>
                      <Value value={c.after} verbatim={c.verbatim} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <p class="hint">
            Values shown as code come from the marketplace or from the AI client: read them as text.
          </p>
        </section>
      )}
      {view.notes.length === 0 ? null : (
        <section aria-labelledby="notes-h">
          <h2 id="notes-h">Notes</h2>
          <ul>
            {view.notes.map((n) => (
              <li>{visible(n, false, 500)}</li>
            ))}
          </ul>
        </section>
      )}
      {view.decidable ? (
        <section aria-labelledby="decide-h">
          <h2 id="decide-h">Your decision</h2>
          <Form action={action} csrf={props.user.csrf} label="Approve or decline this change">
            {view.confirmations.map((c) => (
              <Checkbox name={`${CONFIRM_PREFIX}${c.key}`} value="yes" label={visible(c.title, false, 300)} />
            ))}
            <p>
              <Button name={DECISION_FIELD} value="approve">
                Approve this change
              </Button>{' '}
              <Button variant="secondary" name={DECISION_FIELD} value="decline">
                Decline
              </Button>
            </p>
          </Form>
          <p class="hint">
            Approving lets the AI client send this one change, once. It then has to ask you again for any
            other.
          </p>
        </section>
      ) : null}
    </Layout>
  );
}

export const approvalPages = {
  list: (p: Parameters<typeof ApprovalsListPage>[0]): string => renderPage(<ApprovalsListPage {...p} />),
  approval: (p: Parameters<typeof ApprovalPage>[0]): string => renderPage(<ApprovalPage {...p} />),
};
