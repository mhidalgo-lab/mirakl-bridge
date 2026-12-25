// SPDX-License-Identifier: Apache-2.0
/** @jsxImportSource hono/jsx */
// People screens (P4-04): users, their identity and sessions, and tokens. Pure rendering: the http-app decides who may
// see and do what and passes in only what is shown. Every string below is escaped by Hono; a token's hash is never
// passed in, and the only secret on any page is the one-time device token of `TokenCreatedPage`.
import type { Child } from 'hono/jsx';
import { renderPage } from '../auth-pages.tsx';
import {
  Badge,
  Button,
  type Column,
  DangerForm,
  DataTable,
  EmptyState,
  Facts,
  Form,
  Layout,
  type LayoutUser,
  LinkButton,
  nextHref,
  PageHeader,
  type PanelRole,
  QueryForm,
  SecretOnce,
  SelectField,
  TextField,
  Time,
} from '../components.tsx';
import type { FlashMessage } from '../flash.ts';

export interface PageFrame {
  readonly user: LayoutUser;
  readonly flash?: FlashMessage | null | undefined;
}

const USERS = '/admin/users';
const TOKENS = '/admin/tokens';

const ROLE_TONE = { owner: 'info', admin: 'info', member: 'muted' } as const;

export function RoleBadge(props: { readonly role: PanelRole }): Child {
  return <Badge tone={ROLE_TONE[props.role]}>{props.role}</Badge>;
}

// ---------------------------------------------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------------------------------------------

export interface UserRow {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: PanelRole;
  readonly createdAt: number;
  readonly disabled: boolean;
}

export interface UserFilters {
  /** Email prefix. */
  readonly q?: string | undefined;
  readonly role?: PanelRole | undefined;
  readonly status?: 'enabled' | 'disabled' | undefined;
}

export interface UsersListProps extends PageFrame {
  readonly rows: readonly UserRow[];
  readonly filters: UserFilters;
  /** The cursor of the next page, if any. */
  readonly next?: string | undefined;
  /** The viewer is an owner: offer to end every session on the server. */
  readonly canEndAllSessions?: boolean;
}

const userColumns: readonly Column<UserRow>[] = [
  {
    header: 'Name',
    cell: (u) => <a href={`${USERS}/${encodeURIComponent(u.id)}`}>{u.name}</a>,
  },
  { header: 'Email', cell: (u) => u.email },
  { header: 'Role', cell: (u) => <RoleBadge role={u.role} /> },
  {
    header: 'Status',
    cell: (u) => (u.disabled ? <Badge tone="error">disabled</Badge> : <Badge tone="ok">enabled</Badge>),
  },
  { header: 'Created', cell: (u) => <Time at={u.createdAt} /> },
];

export function UsersListPage(props: UsersListProps): Child {
  const f = props.filters;
  const filtered = f.q !== undefined || f.role !== undefined || f.status !== undefined;
  return (
    <Layout title="Users" user={props.user} current={USERS} flash={props.flash}>
      <PageHeader
        title="Users"
        lead="The people who can sign in or hold tokens. A new person signs in later and is matched by the verified email."
        actions={<LinkButton href={`${USERS}/new`}>Add a person</LinkButton>}
      />
      <QueryForm action={USERS} label="Filter users">
        <TextField
          name="q"
          label="Email starts with"
          value={f.q}
          maxlength={64}
          autocomplete="off"
          spellcheck={false}
        />
        <SelectField
          name="role"
          label="Role"
          value={f.role ?? ''}
          options={[
            { value: '', label: 'Any role' },
            { value: 'owner', label: 'Owner' },
            { value: 'admin', label: 'Admin' },
            { value: 'member', label: 'Member' },
          ]}
        />
        <SelectField
          name="status"
          label="Status"
          value={f.status ?? ''}
          options={[
            { value: '', label: 'Any status' },
            { value: 'enabled', label: 'Enabled' },
            { value: 'disabled', label: 'Disabled' },
          ]}
        />
        <Button variant="secondary">Filter</Button>
      </QueryForm>
      <DataTable
        caption="Users"
        columns={userColumns}
        rows={props.rows}
        empty={filtered ? 'No one matches this filter.' : 'There are no users yet.'}
        next={nextHref(USERS, { q: f.q, role: f.role, status: f.status }, props.next)}
      />
      {props.canEndAllSessions === true ? (
        <section aria-labelledby="end-all-h">
          <h2 id="end-all-h">Every session</h2>
          <p>
            Signs everyone out of the panel, you included. Use it after an incident. Device tokens, admin
            tokens and connected apps are not sessions and keep working: revoke them under{' '}
            <a href="/admin/tokens">Tokens</a> and <a href="/admin/oauth">Connected apps</a>. Sessions at the
            sign-in provider are not ended either.
          </p>
          <DangerForm
            action={`${USERS}/end-all-sessions`}
            csrf={props.user.csrf}
            id="end-all-sessions"
            warning="End every session on this server. Everyone, you included, must sign in again."
            submit="End every session"
          />
        </section>
      ) : null}
    </Layout>
  );
}

export interface UserCreateProps extends PageFrame {
  /** Roles the signed-in person may give (admins: member only). */
  readonly roles: readonly PanelRole[];
  readonly values?: { readonly name?: string; readonly email?: string; readonly role?: string };
  readonly error?: string | undefined;
}

export function UserCreatePage(props: UserCreateProps): Child {
  return (
    <Layout title="Add a person" user={props.user} current={USERS} flash={props.flash}>
      <PageHeader
        title="Add a person"
        lead="They are not emailed. When they sign in with a provider whose verified email matches, they are bound to this record."
      />
      <Form action={USERS} csrf={props.user.csrf} label="Add a person">
        <TextField name="name" label="Name" required maxlength={200} value={props.values?.name} />
        <TextField
          name="email"
          label="Email"
          type="email"
          required
          maxlength={254}
          autocomplete="off"
          value={props.values?.email}
          error={props.error}
        />
        <SelectField
          name="role"
          label="Role"
          value={props.values?.role ?? 'member'}
          options={props.roles.map((r) => ({ value: r, label: r }))}
          hint={
            props.roles.length === 1
              ? 'Only an owner can create an admin or an owner.'
              : 'Owners and admins can manage the server; members only use workspaces.'
          }
        />
        <Button>Add person</Button>
      </Form>
    </Layout>
  );
}

export interface UserDetailProps extends PageFrame {
  readonly person: UserRow;
  /** Absent when the person has not signed in yet. The provider's subject is deliberately not passed in. */
  readonly identity?:
    | {
        readonly provider: string;
        readonly email: string;
        readonly createdAt: number;
        readonly lastSignInAt?: number | undefined;
      }
    | undefined;
  readonly sessions: readonly {
    readonly createdAt: number;
    readonly lastSeenAt: number;
    readonly provider: string;
  }[];
  readonly grants: readonly {
    readonly workspaceId: string;
    readonly workspaceName: string;
    readonly groups: readonly string[];
  }[];
  readonly moreGrants: boolean;
  readonly tokens: { readonly device: number; readonly admin: number };
  /** What the signed-in person may do to this one (the server checks again on every POST). */
  readonly can: {
    readonly role: boolean;
    readonly disable: boolean;
    readonly erase: boolean;
    readonly unbind: boolean;
    readonly endSessions: boolean;
    readonly addToken: boolean;
  };
  readonly roles: readonly PanelRole[];
  readonly self: boolean;
}

export function UserDetailPage(props: UserDetailProps): Child {
  const p = props.person;
  const base = `${USERS}/${encodeURIComponent(p.id)}`;
  const csrf = props.user.csrf;
  return (
    <Layout title={p.name} user={props.user} current={USERS} flash={props.flash}>
      <PageHeader
        title={p.name}
        lead={props.self ? 'This is you.' : undefined}
        actions={
          <LinkButton href={USERS} variant="secondary">
            All users
          </LinkButton>
        }
      />
      <Facts
        items={[
          ['Email', p.email],
          ['Role', <RoleBadge role={p.role} />],
          ['Status', p.disabled ? <Badge tone="error">disabled</Badge> : <Badge tone="ok">enabled</Badge>],
          ['Created', <Time at={p.createdAt} />],
          [
            'Sign-in',
            props.identity === undefined ? (
              'Not signed in yet. The first sign-in with a verified email that matches binds it.'
            ) : (
              <>
                {props.identity.provider}, {props.identity.email}, bound{' '}
                <Time at={props.identity.createdAt} />
                {props.identity.lastSignInAt === undefined ? null : (
                  <>
                    , last sign-in <Time at={props.identity.lastSignInAt} />
                  </>
                )}
              </>
            ),
          ],
          [
            'Tokens',
            <>
              {props.tokens.device} live device, {props.tokens.admin} live admin.{' '}
              <a href={`${TOKENS}?${new URLSearchParams({ user: p.id }).toString()}`}>See tokens</a>
            </>,
          ],
        ]}
      />

      <h2>Access</h2>
      {props.grants.length === 0 ? (
        <EmptyState>No workspace grants.</EmptyState>
      ) : (
        <ul>
          {props.grants.map((g) => (
            <li>
              <a href={`/admin/workspaces/${encodeURIComponent(g.workspaceId)}`}>{g.workspaceName}</a>:{' '}
              {g.groups.length === 0 ? 'no tool groups' : g.groups.join(', ')}
            </li>
          ))}
          {props.moreGrants ? <li>and more, see the workspaces.</li> : null}
        </ul>
      )}

      <h2>Sessions</h2>
      {props.sessions.length === 0 ? (
        <EmptyState>No live sessions.</EmptyState>
      ) : (
        <DataTable
          caption={`Live sessions (${props.sessions.length})`}
          columns={[
            { header: 'Started', cell: (s: (typeof props.sessions)[number]) => <Time at={s.createdAt} /> },
            { header: 'Last seen', cell: (s) => <Time at={s.lastSeenAt} /> },
            { header: 'Provider', cell: (s) => s.provider },
          ]}
          rows={props.sessions}
          empty=""
        />
      )}
      {props.can.endSessions && props.sessions.length > 0 ? (
        <DangerForm
          action={`${base}/sessions`}
          csrf={csrf}
          id="end-sessions"
          warning="End every session of this person. They must sign in again."
          submit="End all sessions"
        />
      ) : null}

      {props.can.role && props.roles.length > 0 ? (
        <>
          <h2>Role</h2>
          <Form action={`${base}/role`} csrf={csrf} label="Change role">
            <SelectField
              name="role"
              label="Role"
              value={p.role}
              options={props.roles.map((r) => ({ value: r, label: r }))}
              hint="Changing a role ends the person's sessions."
            />
            <Button>Change role</Button>
          </Form>
        </>
      ) : props.self ? (
        <p class="hint">You cannot change your own role. Ask another owner.</p>
      ) : null}

      {props.can.addToken ? (
        <>
          <h2>Device token</h2>
          <LinkButton
            href={`${TOKENS}/new?${new URLSearchParams({ user: p.id }).toString()}`}
            variant="secondary"
          >
            Create a device token for this person
          </LinkButton>
        </>
      ) : null}

      <h2>Danger zone</h2>
      {props.can.disable ? (
        p.disabled ? (
          <Form action={`${base}/enable`} csrf={csrf} label="Enable">
            <Button variant="secondary">Enable this person</Button>
          </Form>
        ) : (
          <DangerForm
            action={`${base}/disable`}
            csrf={csrf}
            id="disable"
            warning="Disable this person. Their sessions end and their tokens stop working."
            submit="Disable"
          />
        )
      ) : null}
      {props.can.unbind && props.identity !== undefined ? (
        <DangerForm
          action={`${base}/unbind`}
          csrf={csrf}
          id="unbind"
          warning="Remove the sign-in identity and end the sessions. Their next sign-in binds again by email."
          submit="Unbind identity"
        />
      ) : null}
      {props.can.erase ? (
        <DangerForm
          action={`${base}/erase`}
          csrf={csrf}
          id="erase"
          warning="Erase this person for good: name and email are replaced; tokens, grants, sessions and sign-in are removed. This cannot be undone."
          submit="Erase"
        />
      ) : null}
    </Layout>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------------------------------------------

export interface TokenRow {
  readonly id: string;
  readonly kind: 'device' | 'admin';
  readonly name: string;
  readonly userId: string;
  readonly userName: string;
  readonly workspaceId?: string | undefined;
  readonly workspaceName?: string | undefined;
  readonly createdAt: number;
  readonly expiresAt?: number | undefined;
  readonly revokedAt?: number | undefined;
  readonly lastUsedAt?: number | undefined;
  readonly status: 'live' | 'expired' | 'revoked';
}

export interface TokenFilters {
  readonly user?: string | undefined;
  readonly workspace?: string | undefined;
  readonly kind?: 'device' | 'admin' | undefined;
}

const STATUS_TONE = { live: 'ok', expired: 'muted', revoked: 'error' } as const;

const tokenColumns: readonly Column<TokenRow>[] = [
  { header: 'Name', cell: (t) => <a href={`${TOKENS}/${encodeURIComponent(t.id)}`}>{t.name}</a> },
  { header: 'Kind', cell: (t) => t.kind },
  { header: 'Person', cell: (t) => <a href={`${USERS}/${encodeURIComponent(t.userId)}`}>{t.userName}</a> },
  {
    header: 'Workspace',
    cell: (t) =>
      t.workspaceId === undefined ? (
        '-'
      ) : (
        <a href={`/admin/workspaces/${encodeURIComponent(t.workspaceId)}`}>
          {t.workspaceName ?? t.workspaceId}
        </a>
      ),
  },
  { header: 'Status', cell: (t) => <Badge tone={STATUS_TONE[t.status]}>{t.status}</Badge> },
  { header: 'Created', cell: (t) => <Time at={t.createdAt} /> },
  { header: 'Last used', cell: (t) => (t.lastUsedAt === undefined ? 'never' : <Time at={t.lastUsedAt} />) },
];

export interface TokensListProps extends PageFrame {
  readonly rows: readonly TokenRow[];
  readonly filters: TokenFilters;
  readonly next?: string | undefined;
}

export function TokensListPage(props: TokensListProps): Child {
  const f = props.filters;
  const filtered = f.user !== undefined || f.workspace !== undefined || f.kind !== undefined;
  return (
    <Layout title="Tokens" user={props.user} current={TOKENS} flash={props.flash}>
      <PageHeader
        title="Tokens"
        lead="Device tokens open one workspace; admin tokens use the admin API. A token's text is never shown again after it is made."
        actions={<LinkButton href={`${TOKENS}/new`}>Create a device token</LinkButton>}
      />
      <QueryForm action={TOKENS} label="Filter tokens">
        <SelectField
          name="kind"
          label="Kind"
          value={f.kind ?? ''}
          options={[
            { value: '', label: 'Any kind' },
            { value: 'device', label: 'Device' },
            { value: 'admin', label: 'Admin' },
          ]}
        />
        <TextField
          name="user"
          label="Person id"
          value={f.user}
          maxlength={40}
          autocomplete="off"
          spellcheck={false}
        />
        <TextField
          name="workspace"
          label="Workspace id"
          value={f.workspace}
          maxlength={40}
          autocomplete="off"
          spellcheck={false}
        />
        <Button variant="secondary">Filter</Button>
      </QueryForm>
      <DataTable
        caption="Tokens"
        columns={tokenColumns}
        rows={props.rows}
        empty={filtered ? 'No token matches this filter.' : 'There are no tokens yet.'}
        next={nextHref(TOKENS, { kind: f.kind, user: f.user, workspace: f.workspace }, props.next)}
      />
    </Layout>
  );
}

export interface TokenDetailProps extends PageFrame {
  readonly token: TokenRow;
  readonly canRevoke: boolean;
}

export function TokenDetailPage(props: TokenDetailProps): Child {
  const t = props.token;
  return (
    <Layout title={t.name} user={props.user} current={TOKENS} flash={props.flash}>
      <PageHeader
        title={t.name}
        actions={
          <LinkButton href={TOKENS} variant="secondary">
            All tokens
          </LinkButton>
        }
      />
      <Facts
        items={[
          ['Kind', t.kind],
          ['Person', <a href={`${USERS}/${encodeURIComponent(t.userId)}`}>{t.userName}</a>],
          [
            'Workspace',
            t.workspaceId === undefined ? (
              '-'
            ) : (
              <a href={`/admin/workspaces/${encodeURIComponent(t.workspaceId)}`}>
                {t.workspaceName ?? t.workspaceId}
              </a>
            ),
          ],
          ['Status', <Badge tone={STATUS_TONE[t.status]}>{t.status}</Badge>],
          ['Created', <Time at={t.createdAt} />],
          ['Expires', t.expiresAt === undefined ? 'never' : <Time at={t.expiresAt} />],
          ['Revoked', t.revokedAt === undefined ? '-' : <Time at={t.revokedAt} />],
          ['Last used', t.lastUsedAt === undefined ? 'never' : <Time at={t.lastUsedAt} />],
        ]}
      />
      {props.canRevoke && t.status !== 'revoked' ? (
        <DangerForm
          action={`${TOKENS}/${encodeURIComponent(t.id)}/revoke`}
          csrf={props.user.csrf}
          id="revoke"
          warning={
            t.kind === 'admin'
              ? 'Revoke this admin token. Anything using it stops working at once.'
              : 'Revoke this device token. The client using it stops working at once.'
          }
          submit="Revoke"
        />
      ) : null}
    </Layout>
  );
}

export interface TokenCreateProps extends PageFrame {
  /** Fixed when the person was chosen on their page: shown as text, posted as a hidden id. */
  readonly person?: { readonly id: string; readonly name: string; readonly email: string } | undefined;
  readonly values?: {
    readonly email?: string;
    readonly workspace?: string;
    readonly name?: string;
    readonly days?: string;
  };
  /** What is wrong with each field, shown next to it. */
  readonly errors?: {
    readonly email?: string | undefined;
    readonly workspace?: string | undefined;
    readonly name?: string | undefined;
    readonly days?: string | undefined;
  };
  /** The workspaces to choose from; absent when there are too many to list, and the slug is typed instead. */
  readonly workspaces?: readonly { readonly slug: string; readonly name: string }[] | undefined;
  /** An admin makes tokens for themself only: no one else is offered (ADR-0022). */
  readonly selfOnly?: boolean | undefined;
}

export function TokenCreatePage(props: TokenCreateProps): Child {
  return (
    <Layout title="Create a device token" user={props.user} current={TOKENS} flash={props.flash}>
      <PageHeader
        title="Create a device token"
        lead={
          props.selfOnly === true
            ? 'For you, on a workspace where you have a grant. Only an owner can make a token for someone else. The text is shown once on the next page.'
            : 'For a person who has a grant on the workspace (not on a personal workspace: its tokens are made by the person). Making one for someone else asks you to sign in again. The text is shown once on the next page.'
        }
      />
      <Form action={TOKENS} csrf={props.user.csrf} label="Create a device token">
        {props.person === undefined ? (
          <TextField
            name="email"
            label="Person's email"
            type="email"
            required
            maxlength={254}
            autocomplete="off"
            value={props.values?.email}
            error={props.errors?.email}
          />
        ) : (
          <>
            <input type="hidden" name="userId" value={props.person.id} />
            <p>
              For <strong>{props.person.name}</strong> ({props.person.email}).
            </p>
            {props.errors?.email ? <p class="error">{props.errors.email}</p> : null}
          </>
        )}
        {props.workspaces === undefined ? (
          <TextField
            name="workspace"
            label="Workspace slug"
            hint="The part of its address after /w/, not its display name."
            required
            maxlength={40}
            autocomplete="off"
            spellcheck={false}
            value={props.values?.workspace}
            error={props.errors?.workspace}
          />
        ) : (
          <SelectField
            name="workspace"
            label="Workspace"
            hint={
              props.workspaces.length === 0 ? 'There is no workspace to choose. Add one first.' : undefined
            }
            required
            value={props.values?.workspace}
            error={props.errors?.workspace}
            options={[
              { value: '', label: 'Choose a workspace' },
              ...props.workspaces.map((w) => ({ value: w.slug, label: `${w.name} (${w.slug})` })),
            ]}
          />
        )}
        <TextField
          name="name"
          label="Label"
          hint="For example laptop."
          required
          maxlength={100}
          value={props.values?.name}
          error={props.errors?.name}
        />
        <TextField
          name="days"
          label="Valid for (days)"
          type="number"
          min={1}
          max={365}
          inputmode="numeric"
          hint="Empty: the default for device tokens."
          value={props.values?.days}
          error={props.errors?.days}
        />
        <Button>Create token</Button>
      </Form>
    </Layout>
  );
}

/** The response to a successful create: the token text once, on a page that is never cached or linked. */
export function TokenCreatedPage(
  props: PageFrame & { readonly token: string; readonly name: string },
): Child {
  return (
    <Layout title="Token created" user={props.user} current={TOKENS} flash={props.flash}>
      <PageHeader title="Token created" lead="Give it to the person now. It cannot be shown again." />
      <SecretOnce id="new-token" label={props.name} value={props.token} />
      <LinkButton href={TOKENS} variant="secondary">
        Back to tokens
      </LinkButton>
    </Layout>
  );
}

export const usersListPage = (p: UsersListProps): string => renderPage(<UsersListPage {...p} />);
export const userCreatePage = (p: UserCreateProps): string => renderPage(<UserCreatePage {...p} />);
export const userDetailPage = (p: UserDetailProps): string => renderPage(<UserDetailPage {...p} />);
export const tokensListPage = (p: TokensListProps): string => renderPage(<TokensListPage {...p} />);
export const tokenDetailPage = (p: TokenDetailProps): string => renderPage(<TokenDetailPage {...p} />);
export const tokenCreatePage = (p: TokenCreateProps): string => renderPage(<TokenCreatePage {...p} />);
export const tokenCreatedPage = (p: Parameters<typeof TokenCreatedPage>[0]): string =>
  renderPage(<TokenCreatedPage {...p} />);
