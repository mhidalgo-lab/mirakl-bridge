// SPDX-License-Identifier: Apache-2.0
/** @jsxImportSource hono/jsx */
// The account screens, for every signed-in person (P4-06, P4-07): workspaces and the connect page, own devices, own
// personal keys, own sessions. Pages only render what the server hands them; nothing here reads storage.
import type { Child } from 'hono/jsx';
import type { JSX } from 'hono/jsx/jsx-runtime';
import { renderPage } from '../auth-pages.tsx';
import {
  Badge,
  Button,
  Checkbox,
  DangerForm,
  DataTable,
  EmptyState,
  Facts,
  Form,
  Layout,
  type LayoutUser,
  LinkButton,
  PageHeader,
  SecretOnce,
  TextField,
  Time,
} from '../components.tsx';
import type { FlashMessage } from '../flash.ts';
import type { ClientSnippet } from '../snippets.ts';
import { oauthClientLabel } from './oauth.tsx';

interface Common {
  readonly user: LayoutUser;
  readonly flash?: FlashMessage | null | undefined;
}

export type WorkspaceMode = 'stored' | 'pass-through' | 'personal';

const MODE_TEXT: Readonly<Record<WorkspaceMode, string>> = {
  stored: 'shared key',
  'pass-through': 'your key in every request',
  personal: 'your own key',
};

/** `Name (slug)` capped for display: workspace names are admin-written text, still escaped by the renderer. */
const cap = (text: string, max = 80): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// ---------------------------------------------------------------------------------------------------------------
// /account: the workspaces of this person

export interface AccountWorkspaceItem {
  readonly slug: string;
  readonly name: string;
  readonly mode: WorkspaceMode;
  readonly role: 'operator' | 'seller';
  /** Personal workspaces: whether the person has stored their key. */
  readonly hasKey?: boolean;
}

export function AccountHomePage(
  props: Common & {
    readonly items: readonly AccountWorkspaceItem[];
    readonly next?: string | null;
  },
): JSX.Element {
  return (
    <Layout title="Connect" user={props.user} current="/account" flash={props.flash}>
      <PageHeader
        title="Connect a client"
        lead="The workspaces you may use. Pick one to get its address and the settings for your AI client."
      />
      <DataTable
        caption="Your workspaces"
        rows={props.items}
        next={props.next ?? null}
        empty="You have no workspace yet. Ask an admin of this server to give you access."
        columns={[
          {
            header: 'Workspace',
            cell: (w: AccountWorkspaceItem) => (
              <a href={`/account/connect/${encodeURIComponent(w.slug)}`}>{cap(w.name)}</a>
            ),
          },
          { header: 'Role', cell: (w) => w.role },
          { header: 'Key', cell: (w) => MODE_TEXT[w.mode] },
          {
            header: 'Status',
            cell: (w) =>
              w.mode !== 'personal' ? (
                <Badge tone="ok">ready</Badge>
              ) : w.hasKey === true ? (
                <Badge tone="ok">key stored</Badge>
              ) : (
                <Badge tone="error">needs your key</Badge>
              ),
          },
        ]}
      />
    </Layout>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// /account/connect/<slug>

export interface ConnectView {
  readonly slug: string;
  readonly name: string;
  readonly mode: WorkspaceMode;
  readonly role: 'operator' | 'seller';
  readonly mcpUrl: string;
  /** A personal workspace whose key the person has not stored yet. */
  readonly needsKey: boolean;
  /** The person's grant allows writes (ADR-0024): the form offers a "may write" box, unticked. */
  readonly canWrite?: boolean;
}

export interface CreatedDevice {
  /** The token text: rendered once, in this response only. */
  readonly token: string;
  readonly name: string;
  readonly expiresAt: number;
}

function SnippetList(props: { readonly snippets: readonly ClientSnippet[] }): JSX.Element {
  return (
    <>
      {props.snippets.map((s) => (
        <section class="snippet" aria-labelledby={`snip-${s.id}-h`}>
          <h3 id={`snip-${s.id}-h`}>{s.label}</h3>
          <p>{s.where}</p>
          <pre>
            <code id={`snip-${s.id}`}>{s.code}</code>
          </pre>
          <p class="copy-row">
            <button type="button" class="button button-secondary" data-copy={`snip-${s.id}`} hidden>
              {`Copy ${s.label} settings`}
            </button>
          </p>
        </section>
      ))}
    </>
  );
}

export function ConnectPage(
  props: Common & {
    readonly view: ConnectView;
    readonly snippets: readonly ClientSnippet[];
    /** Set only in the response to the POST that made the token. */
    readonly created?: CreatedDevice;
    /** OAuth is served: clients that support it can connect with just the address. */
    readonly oauthEnabled?: boolean;
  },
): JSX.Element {
  const { view, created } = props;
  const here = `/account/connect/${encodeURIComponent(view.slug)}`;
  return (
    <Layout title={`Connect: ${cap(view.name)}`} user={props.user} current="/account" flash={props.flash}>
      <PageHeader
        title={`Connect to ${cap(view.name)}`}
        actions={
          <LinkButton href="/account" variant="secondary">
            All workspaces
          </LinkButton>
        }
      />
      <Facts
        items={[
          ['Address', <code>{view.mcpUrl}</code>],
          ['Role', view.role],
          ['Key', MODE_TEXT[view.mode]],
        ]}
      />
      {view.needsKey || props.oauthEnabled !== true ? null : (
        <p>
          Clients that support OAuth can connect with just this address: <code>{view.mcpUrl}</code>. They open
          a page here where you approve them.
        </p>
      )}
      {view.needsKey ? (
        <EmptyState>
          This workspace uses your own Mirakl key and you have not stored one yet.{' '}
          <a href="/account/keys">Store your key</a> first, then come back to connect a client.
        </EmptyState>
      ) : created === undefined ? (
        <section aria-labelledby="new-token">
          <h2 id="new-token">Create a device token</h2>
          <p>
            A device token lets one client use this workspace as you. It works until it expires or you revoke
            it under <a href="/account/devices">My devices</a>.
          </p>
          <Form action={here} csrf={props.user.csrf} label="Create a device token">
            <TextField
              name="name"
              label="Name"
              hint="Which client or computer this token is for, for example “work laptop”."
              required
              maxlength={100}
              autocomplete="off"
            />
            {view.canWrite === true ? (
              <Checkbox
                name="writes"
                label="This token may propose changes (experimental writes)"
                hint="Off by default. Every change still waits for your approval, and writes are unverified on a real Mirakl instance."
              />
            ) : null}
            <Button>Create device token</Button>
          </Form>
        </section>
      ) : (
        <section aria-labelledby="token-made">
          <h2 id="token-made">Your device token</h2>
          <SecretOnce
            id="device-token"
            label={`Device token “${cap(created.name, 100)}”`}
            value={created.token}
          />
          <p>
            It expires on <Time at={created.expiresAt} />. The settings below already contain it, so the whole
            of this page is secret: do not share or save it.
          </p>
        </section>
      )}
      {view.needsKey ? null : (
        <section aria-labelledby="client-settings">
          <h2 id="client-settings">Settings for your client</h2>
          {created === undefined ? (
            <p>
              These carry a placeholder. Create a device token above and the same settings come back with it
              filled in.
            </p>
          ) : null}
          <SnippetList snippets={props.snippets} />
        </section>
      )}
    </Layout>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// /account/devices

export interface DeviceItem {
  readonly id: string;
  readonly name: string;
  readonly workspaceName: string;
  readonly createdAt: number;
  readonly lastUsedAt?: number | undefined;
  readonly expiresAt?: number | undefined;
  readonly revoked: boolean;
  readonly expired: boolean;
  /** The token may use write tools (ADR-0024), when every other switch allows it. */
  readonly writes?: boolean;
  /** Set when the device was made by an OAuth consent: the app it belongs to. */
  readonly oauth?: {
    readonly clientName?: string | undefined;
    readonly verifiedHost?: string | undefined;
    readonly kind: 'cimd' | 'dcr';
  };
}

export function DevicesPage(
  props: Common & {
    readonly items: readonly DeviceItem[];
    readonly next?: string | null;
  },
): JSX.Element {
  return (
    <Layout title="My devices" user={props.user} current="/account/devices" flash={props.flash}>
      <PageHeader
        title="My devices"
        lead="The device tokens made for you. Revoke one that you no longer use: the client holding it stops working at once."
      />
      <DataTable
        caption="Your device tokens"
        rows={props.items}
        next={props.next ?? null}
        empty="You have no device tokens. Make one on the connect page of a workspace."
        columns={[
          {
            header: 'Name',
            cell: (d: DeviceItem) =>
              d.oauth === undefined
                ? cap(d.name, 100)
                : `Connected app: ${oauthClientLabel({
                    ...(d.oauth.clientName === undefined ? {} : { name: d.oauth.clientName }),
                    ...(d.oauth.verifiedHost === undefined ? {} : { verifiedHost: d.oauth.verifiedHost }),
                    kind: d.oauth.kind,
                  })}`,
          },
          { header: 'Workspace', cell: (d) => cap(d.workspaceName) },
          {
            header: 'May write',
            cell: (d) => (d.writes === true ? <Badge tone="info">writes</Badge> : 'read-only'),
          },
          { header: 'Created', cell: (d) => <Time at={d.createdAt} /> },
          {
            header: 'Last used',
            cell: (d) => (d.lastUsedAt === undefined ? 'never' : <Time at={d.lastUsedAt} />),
          },
          {
            header: 'Expires',
            cell: (d) => (d.expiresAt === undefined ? 'never' : <Time at={d.expiresAt} />),
          },
          {
            header: 'Status',
            cell: (d) =>
              d.revoked ? (
                <Badge tone="muted">revoked</Badge>
              ) : d.expired ? (
                <Badge tone="muted">expired</Badge>
              ) : (
                <Badge tone="ok">live</Badge>
              ),
          },
          {
            header: 'Action',
            cell: (d) =>
              d.revoked || d.expired ? null : (
                <DangerForm
                  action={`/account/devices/${encodeURIComponent(d.id)}/revoke`}
                  csrf={props.user.csrf}
                  id={`revoke-${d.id}`}
                  warning="Revoke this token. The client using it stops working at once."
                  submit="Revoke"
                />
              ),
          },
        ]}
      />
    </Layout>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// /account/keys

export interface KeyItem {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly role: 'operator' | 'seller';
  readonly key?: {
    /** Last characters of the key, as stored (`Secret.hint()`). */
    readonly hint: string;
    readonly status: 'ok' | 'mismatch' | 'failed' | 'unknown' | 'unchecked';
    readonly checkedAt?: number | undefined;
    readonly createdAt: number;
  };
}

const STATUS_TEXT: Readonly<
  Record<NonNullable<KeyItem['key']>['status'], [string, 'ok' | 'error' | 'muted']>
> = {
  ok: ['accepted by the instance', 'ok'],
  mismatch: ['wrong role', 'error'],
  failed: ['not accepted', 'error'],
  unknown: ['not checked (instance unreachable)', 'muted'],
  unchecked: ['not checked', 'muted'],
};

function keyFacts(k: KeyItem): (readonly [string, Child])[] {
  const facts: (readonly [string, Child])[] = [
    ['Needed', k.role === 'seller' ? 'a shop (seller) API key' : 'an operator token'],
  ];
  if (k.key === undefined) {
    facts.push(['Your key', <Badge tone="error">none stored</Badge>]);
    return facts;
  }
  const [text, tone] = STATUS_TEXT[k.key.status];
  facts.push([
    'Your key',
    <>
      <code>{k.key.hint}</code> <Badge tone={tone}>{text}</Badge>
    </>,
  ]);
  facts.push(['Stored', <Time at={k.key.createdAt} />]);
  if (k.key.checkedAt !== undefined) facts.push(['Checked', <Time at={k.key.checkedAt} />]);
  return facts;
}

export function KeysPage(
  props: Common & {
    readonly items: readonly KeyItem[];
    readonly next?: string | null;
  },
): JSX.Element {
  return (
    <Layout title="My keys" user={props.user} current="/account/keys" flash={props.flash}>
      <PageHeader
        title="My keys"
        lead="Some workspaces use your own Mirakl key instead of a shared one. Store it here: it is checked against the marketplace when you save it, kept encrypted, and never shown again."
      />
      {props.items.length === 0 ? (
        <EmptyState>None of your workspaces uses your own key.</EmptyState>
      ) : (
        props.items.map((k) => (
          <section class="card" aria-labelledby={`key-${k.workspaceId}`}>
            <h2 id={`key-${k.workspaceId}`}>{cap(k.workspaceName)}</h2>
            <Facts items={keyFacts(k)} />
            <Form
              action="/account/keys"
              csrf={props.user.csrf}
              label={`Store a key for ${cap(k.workspaceName)}`}
            >
              <input type="hidden" name="workspace" value={k.workspaceId} />
              <TextField
                name={`secret-${k.workspaceId}`}
                label={k.key === undefined ? 'Your key' : 'New key (replaces the stored one)'}
                type="password"
                autocomplete="off"
                required
                maxlength={2048}
              />
              <Button>{k.key === undefined ? 'Check and store' : 'Check and replace'}</Button>
            </Form>
            {k.key === undefined ? null : (
              <DangerForm
                action="/account/keys/delete"
                csrf={props.user.csrf}
                id={`delete-${k.workspaceId}`}
                warning="Delete my stored key. Clients using this workspace stop working until I store another."
                submit="Delete key"
              >
                <input type="hidden" name="workspace" value={k.workspaceId} />
              </DangerForm>
            )}
          </section>
        ))
      )}
      {props.next === undefined || props.next === null ? null : (
        <nav class="pager" aria-label="Keys pages">
          <a class="button button-secondary" href={props.next} rel="next">
            Next page
          </a>
        </nav>
      )}
    </Layout>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// /account/sessions

export interface SessionItem {
  readonly id: string;
  readonly provider: string;
  readonly createdAt: number;
  readonly lastSeenAt: number;
  readonly current: boolean;
}

export function SessionsPage(
  props: Common & {
    readonly items: readonly SessionItem[];
    readonly next?: string | null;
  },
): JSX.Element {
  const others = props.items.some((s) => !s.current) || (props.next ?? null) !== null;
  return (
    <Layout title="My sessions" user={props.user} current="/account/sessions" flash={props.flash}>
      <PageHeader title="My sessions" lead="The browsers where you are signed in to this server." />
      <DataTable
        caption="Your sessions"
        rows={props.items}
        next={props.next ?? null}
        empty="No sessions."
        columns={[
          { header: 'Signed in with', cell: (s: SessionItem) => s.provider },
          { header: 'Started', cell: (s) => <Time at={s.createdAt} /> },
          { header: 'Last seen', cell: (s) => <Time at={s.lastSeenAt} /> },
          { header: 'This browser', cell: (s) => (s.current ? <Badge tone="info">this one</Badge> : null) },
        ]}
      />
      {others ? (
        <DangerForm
          action="/account/sessions/end-others"
          csrf={props.user.csrf}
          id="end-others"
          warning="Sign out everywhere else. Every other browser has to sign in again."
          submit="Sign out everywhere else"
        />
      ) : null}
    </Layout>
  );
}

export const accountPages = {
  home: (p: Parameters<typeof AccountHomePage>[0]): string => renderPage(<AccountHomePage {...p} />),
  connect: (p: Parameters<typeof ConnectPage>[0]): string => renderPage(<ConnectPage {...p} />),
  devices: (p: Parameters<typeof DevicesPage>[0]): string => renderPage(<DevicesPage {...p} />),
  keys: (p: Parameters<typeof KeysPage>[0]): string => renderPage(<KeysPage {...p} />),
  sessions: (p: Parameters<typeof SessionsPage>[0]): string => renderPage(<SessionsPage {...p} />),
};
