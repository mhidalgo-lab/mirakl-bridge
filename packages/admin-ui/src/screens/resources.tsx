// SPDX-License-Identifier: Apache-2.0
/** @jsxImportSource hono/jsx */
// Resource screens (P4-04): instances, credentials, workspaces and grants. Pages only render what the server hands
// them as plain data; nothing here reads storage or calls Mirakl. A credential's secret has no field in any view type:
// the only place one can be typed is a `type=password` input that is never given a value. Shop names are upstream text
// (from `list_shops`): they appear only as escaped option labels, already cleaned and length-capped by the server.
import type { Child } from 'hono/jsx';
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
  QueryForm,
  SelectField,
  TextField,
  Time,
} from '../components.tsx';
import type { FlashMessage } from '../flash.ts';
import { localHref } from '../href.ts';
import { QuotaForm, type QuotaValues } from './quotas.tsx';

interface Common {
  readonly user: LayoutUser;
  readonly flash?: FlashMessage | null;
}

// ---------------------------------------------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------------------------------------------

const MAX_SHOWN = 200;
/** A value from storage, shortened for a table cell (the full value is on the detail page). */
const short = (text: string, max = 60): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const id = (value: string): Child => <code>{short(value, MAX_SHOWN)}</code>;

export interface ValidationView {
  readonly status: 'ok' | 'mismatch' | 'failed' | 'unknown';
  readonly checkedAt: number;
  readonly detectedRole?: 'operator' | 'seller' | undefined;
  readonly shopId?: number | undefined;
  readonly errorCode?: string | undefined;
}

/** What a probe found, in our own words (never text from the instance). */
export function validationSentence(v: ValidationView | undefined): string {
  if (v === undefined) return 'Not checked yet.';
  switch (v.status) {
    case 'ok':
      return v.shopId === undefined
        ? 'The instance accepted it with the declared role.'
        : `The instance accepted it with the declared role. It belongs to shop ${v.shopId}.`;
    case 'mismatch':
      return `The instance accepted it, but as ${v.detectedRole === 'seller' ? 'a shop (seller)' : 'an operator'} key, not the declared role.`;
    case 'failed':
      return 'The instance refused it.';
    case 'unknown':
      return 'It could not be checked (the instance did not answer clearly).';
  }
}

function ValidationBadge(props: { readonly v: ValidationView | undefined }): Child {
  const v = props.v;
  if (v === undefined) return <Badge tone="muted">not checked</Badge>;
  const tone = v.status === 'ok' ? 'ok' : v.status === 'unknown' ? 'muted' : 'error';
  const word = { ok: 'valid', mismatch: 'wrong role', failed: 'refused', unknown: 'unknown' }[v.status];
  return <Badge tone={tone}>{word}</Badge>;
}

const yesNo = (on: boolean): Child => <Badge tone={on ? 'info' : 'muted'}>{on ? 'on' : 'off'}</Badge>;

const groupList = (groups: readonly string[]): string => (groups.length === 0 ? 'none' : groups.join(', '));

function GroupBoxes(props: {
  readonly choices: readonly string[];
  readonly selected: readonly string[];
  readonly prefix: string;
}): Child {
  return (
    <fieldset class="field">
      <legend>Tool groups</legend>
      {props.choices.map((g) => (
        <Checkbox
          name="groups"
          id={`${props.prefix}-group-${g}`}
          value={g}
          label={g}
          checked={props.selected.includes(g)}
        />
      ))}
    </fieldset>
  );
}

/**
 * The customer-data and accounting switches (ADR-0018). Turning one on needs an owner: an admin sees a switch that is
 * off as text, and one that is on as a box they can clear.
 */
function Switches(props: {
  readonly isOwner: boolean;
  readonly customerData: boolean;
  readonly accounting: boolean;
  readonly prefix: string;
}): Child {
  const one = (name: 'customerData' | 'accounting', label: string, on: boolean): Child =>
    props.isOwner || on ? (
      <Checkbox
        name={name}
        id={`${props.prefix}-${name}`}
        label={label}
        checked={on}
        {...(props.isOwner ? {} : { hint: 'You can turn this off; only an owner can turn it on.' })}
      />
    ) : (
      <p>
        {label}: <Badge tone="muted">off</Badge> <span class="hint">Only an owner can turn this on.</span>
      </p>
    );
  return (
    <fieldset class="field">
      <legend>Data switches</legend>
      {one('customerData', 'Customer personal data (names, addresses)', props.customerData)}
      {one('accounting', 'Accounting documents', props.accounting)}
    </fieldset>
  );
}

/** What the deployment's environment allows of writes (ADR-0024): both `MB_WRITES` and `MB_WRITES_EXPERIMENTAL`. */
export interface DeploymentWrites {
  readonly enabled: boolean;
  readonly experimental: boolean;
}

function DeploymentNote(props: { readonly deployment: DeploymentWrites }): Child {
  const d = props.deployment;
  const missing = [
    ...(d.enabled ? [] : ['MB_WRITES=true']),
    ...(d.experimental ? [] : ['MB_WRITES_EXPERIMENTAL=true']),
  ];
  return missing.length === 0 ? (
    <p class="hint">
      This deployment allows writes (<code>MB_WRITES</code> and <code>MB_WRITES_EXPERIMENTAL</code> are on).
    </p>
  ) : (
    <p class="hint">
      Writes are off for this whole deployment: the server owner must also set{' '}
      <code>{missing.join(' and ')}</code>. These switches have no effect until then.
    </p>
  );
}

/**
 * The write switches (ADR-0024, experimental). Like the data switches, turning one on needs an owner: an admin sees a
 * switch that is off as text, and one that is on as a box they can clear. Writes are unverified on a real Mirakl
 * instance, so the warning sits next to the switches.
 */
function WriteSwitches(props: {
  readonly isOwner: boolean;
  readonly prefix: string;
  readonly deployment: DeploymentWrites;
  readonly writes: boolean;
  /** Workspace only. */
  readonly workspace?: { readonly writesExperimental: boolean; readonly approvalPolicy: 'panel' | 'client' };
}): Child {
  const box = (name: string, label: string, on: boolean): Child =>
    props.isOwner || on ? (
      <Checkbox
        name={name}
        id={`${props.prefix}-${name}`}
        label={label}
        checked={on}
        {...(props.isOwner ? {} : { hint: 'You can turn this off; only an owner can turn it on.' })}
      />
    ) : (
      <p>
        {label}: <Badge tone="muted">off</Badge> <span class="hint">Only an owner can turn this on.</span>
      </p>
    );
  const ws = props.workspace;
  return (
    <fieldset class="field">
      <legend>Writes (experimental)</legend>
      <p class="hint">
        Experimental: writes are unverified on a real Mirakl instance. Every change is previewed and approved
        by a person, one attempt at a time.
      </p>
      <DeploymentNote deployment={props.deployment} />
      {box(
        'writes',
        ws === undefined ? 'This person may propose writes' : 'Allow writes on this workspace',
        props.writes,
      )}
      {ws === undefined
        ? null
        : box(
            'writesExperimental',
            'I understand writes are unverified on a real instance',
            ws.writesExperimental,
          )}
      {ws === undefined ? null : props.isOwner || ws.approvalPolicy === 'client' ? (
        <SelectField
          name="approvalPolicy"
          label="Who approves a write"
          value={ws.approvalPolicy}
          options={[
            { value: 'panel', label: 'The person, in the panel (recommended)' },
            { value: 'client', label: "The person, in their AI client (the client's confirmation prompt)" },
          ]}
          {...(props.isOwner
            ? {}
            : { hint: 'You can set this back to the panel; only an owner can choose the client.' })}
        />
      ) : (
        <p>
          Who approves a write: <Badge tone="muted">the panel</Badge>{' '}
          <span class="hint">Only an owner can let the client approve.</span>
        </p>
      )}
    </fieldset>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Instances
// ---------------------------------------------------------------------------------------------------------------

export interface InstanceRow {
  readonly id: string;
  readonly name: string;
  readonly apiBase: string;
  readonly tokenUrl?: string | undefined;
  readonly createdAt: number;
}

export function InstancesPage(
  props: Common & {
    readonly items: readonly InstanceRow[];
    readonly next: string | null;
    readonly isOwner: boolean;
  },
): Child {
  return (
    <Layout title="Instances" user={props.user} current="/admin/instances" flash={props.flash}>
      <PageHeader
        title="Instances"
        lead="The Mirakl instances this server may talk to."
        actions={
          props.isOwner ? <LinkButton href="/admin/instances/new">Add an instance</LinkButton> : undefined
        }
      />
      <DataTable
        caption="Instances"
        rows={props.items}
        next={props.next}
        empty="No instances yet."
        columns={[
          {
            header: 'Name',
            cell: (r) => <a href={localHref(`/admin/instances/${r.id}`)}>{short(r.name)}</a>,
          },
          { header: 'API address', cell: (r) => short(r.apiBase, 80) },
          { header: 'Added', cell: (r) => <Time at={r.createdAt} /> },
        ]}
      />
    </Layout>
  );
}

export function InstanceNewPage(props: Common): Child {
  return (
    <Layout title="Add an instance" user={props.user} current="/admin/instances" flash={props.flash}>
      <PageHeader title="Add an instance" lead="Only an owner can add an instance." />
      <Form action="/admin/instances" csrf={props.user.csrf} label="Add an instance">
        <TextField
          name="name"
          label="Name"
          required
          maxlength={32}
          hint="Lower-case letters, digits, - and _, starting with a letter."
        />
        <TextField
          name="apiBase"
          label="API address"
          type="url"
          required
          maxlength={300}
          hint="The https address of the instance's API. The server's policy decides which addresses are allowed."
        />
        <SelectField
          name="environment"
          label="Authentication server"
          options={[
            { value: '', label: 'Default' },
            { value: 'production', label: 'Production' },
            { value: 'test', label: 'Test' },
            { value: 'preprod', label: 'Pre-production' },
            { value: 'dev', label: 'Development' },
          ]}
        />
        <TextField
          name="tokenUrl"
          label="Token address (optional)"
          type="url"
          maxlength={300}
          hint="Only when the instance uses its own OAuth server. Leave the list above on Default then."
        />
        <Button>Add instance</Button>
      </Form>
    </Layout>
  );
}

export function InstanceDetailPage(
  props: Common & { readonly instance: InstanceRow; readonly isOwner: boolean },
): Child {
  const i = props.instance;
  return (
    <Layout
      title={`Instance ${short(i.name)}`}
      user={props.user}
      current="/admin/instances"
      flash={props.flash}
    >
      <PageHeader title={`Instance ${short(i.name)}`} />
      <Facts
        items={[
          ['Id', id(i.id)],
          ['Name', i.name],
          ['API address', i.apiBase],
          ['Token address', i.tokenUrl ?? 'Default'],
          ['Added', <Time at={i.createdAt} />],
        ]}
      />
      <p>
        <a href={localHref(`/admin/credentials?instance=${i.id}`)}>Credentials of this instance</a>
      </p>
      {props.isOwner ? (
        <section aria-label="Delete this instance">
          <h2>Delete</h2>
          <DangerForm
            action={`/admin/instances/${i.id}/delete`}
            csrf={props.user.csrf}
            id="instance-delete"
            warning="Delete this instance. It is refused while a credential or workspace still uses it."
            submit="Delete instance"
          />
        </section>
      ) : null}
    </Layout>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------------------------------------------

export interface CredentialRow {
  readonly id: string;
  readonly instanceId: string;
  /** The instance's name when the server knows it. */
  readonly instanceName?: string | undefined;
  readonly name: string;
  readonly role: 'operator' | 'seller';
  readonly authKind: 'api-key' | 'bearer' | 'oauth2';
  /** Last four characters of the secret. The only part of it any page shows. */
  readonly hint: string;
  readonly clientId?: string | undefined;
  readonly shopId?: number | undefined;
  readonly validation?: ValidationView | undefined;
  readonly createdAt: number;
}

export interface Choice {
  readonly id: string;
  readonly name: string;
}

export function CredentialsPage(
  props: Common & {
    readonly items: readonly CredentialRow[];
    readonly next: string | null;
    readonly isOwner: boolean;
    readonly instanceFilter?: string | undefined;
  },
): Child {
  return (
    <Layout title="Credentials" user={props.user} current="/admin/credentials" flash={props.flash}>
      <PageHeader
        title="Credentials"
        lead="Keys the team server uses for stored workspaces. Secrets are never shown again after they are saved."
        actions={
          props.isOwner ? <LinkButton href="/admin/credentials/new">Add a credential</LinkButton> : undefined
        }
      />
      {props.instanceFilter === undefined ? null : (
        <p>
          Showing one instance. <a href="/admin/credentials">Show all</a>
        </p>
      )}
      <DataTable
        caption="Credentials"
        rows={props.items}
        next={props.next}
        empty="No credentials yet."
        columns={[
          {
            header: 'Name',
            cell: (r) => <a href={localHref(`/admin/credentials/${r.id}`)}>{short(r.name)}</a>,
          },
          { header: 'Instance', cell: (r) => short(r.instanceName ?? r.instanceId) },
          { header: 'Role', cell: (r) => r.role },
          { header: 'Secret', cell: (r) => `ends in ${r.hint}` },
          { header: 'Check', cell: (r) => <ValidationBadge v={r.validation} /> },
        ]}
      />
    </Layout>
  );
}

export function CredentialNewPage(
  props: Common & { readonly instances: readonly Choice[]; readonly selected?: string | undefined },
): Child {
  return (
    <Layout title="Add a credential" user={props.user} current="/admin/credentials" flash={props.flash}>
      <PageHeader
        title="Add a credential"
        lead="Only an owner can add one. The server checks the key against the instance first and stores it only if it works as declared. The secret is never shown again."
      />
      {props.instances.length === 0 ? (
        <EmptyState>
          Add an <a href="/admin/instances">instance</a> first.
        </EmptyState>
      ) : (
        <Form action="/admin/credentials" csrf={props.user.csrf} label="Add a credential">
          <SelectField
            name="instanceId"
            label="Instance"
            required
            value={props.selected}
            options={props.instances.map((i) => ({ value: i.id, label: short(i.name) }))}
          />
          <TextField
            name="name"
            label="Name"
            required
            maxlength={32}
            hint="Lower-case letters, digits, - and _, starting with a letter. Unique per instance."
          />
          <SelectField
            name="role"
            label="Role"
            required
            options={[
              { value: 'operator', label: 'Operator (the marketplace)' },
              { value: 'seller', label: 'Seller (one shop)' },
            ]}
          />
          <SelectField
            name="authKind"
            label="Kind of secret"
            required
            options={[
              { value: 'api-key', label: 'API key' },
              { value: 'bearer', label: 'Bearer token' },
              { value: 'oauth2', label: 'OAuth client secret' },
            ]}
          />
          <TextField
            name="clientId"
            label="OAuth client id"
            maxlength={200}
            hint="Only for an OAuth client secret."
          />
          <TextField
            name="shopId"
            label="Shop id (optional)"
            type="number"
            min={1}
            inputmode="numeric"
            hint="Only for a seller user who has several shops."
          />
          <TextField name="secret" label="Secret" type="password" required maxlength={2048} />
          <Button>Check and save</Button>
        </Form>
      )}
    </Layout>
  );
}

export function CredentialDetailPage(
  props: Common & { readonly credential: CredentialRow; readonly isOwner: boolean },
): Child {
  const c = props.credential;
  const base = `/admin/credentials/${c.id}`;
  return (
    <Layout
      title={`Credential ${short(c.name)}`}
      user={props.user}
      current="/admin/credentials"
      flash={props.flash}
    >
      <PageHeader title={`Credential ${short(c.name)}`} />
      <Facts
        items={[
          ['Id', id(c.id)],
          ['Name', c.name],
          [
            'Instance',
            <a href={localHref(`/admin/instances/${c.instanceId}`)}>
              {short(c.instanceName ?? c.instanceId)}
            </a>,
          ],
          ['Role', c.role],
          ['Kind of secret', c.authKind],
          ['OAuth client id', c.clientId ?? 'none'],
          ['Secret', `ends in ${c.hint}`],
          ['Chosen shop', c.shopId === undefined ? 'none' : String(c.shopId)],
          ['Last check', c.validation === undefined ? 'never' : <Time at={c.validation.checkedAt} />],
          ['Check result', <ValidationBadge v={c.validation} />],
          ['What it means', validationSentence(c.validation)],
          ['Added', <Time at={c.createdAt} />],
        ]}
      />
      <section aria-label="Check again">
        <h2>Check again</h2>
        <Form action={`${base}/validate`} csrf={props.user.csrf} label="Check this credential again">
          <p>Asks the instance again whether the stored key still works.</p>
          <Button variant="secondary">Check now</Button>
        </Form>
      </section>
      {props.isOwner ? (
        <>
          <section aria-label="Replace the secret">
            <h2>Replace the secret</h2>
            <Form action={`${base}/secret`} csrf={props.user.csrf} label="Replace the secret">
              <TextField
                name="secret"
                label="New secret"
                type="password"
                required
                maxlength={2048}
                hint="Checked against the instance first; the old secret stays if the new one does not work."
              />
              <Button>Check and replace</Button>
            </Form>
          </section>
          <section aria-label="Delete this credential">
            <h2>Delete</h2>
            <DangerForm
              action={`${base}/delete`}
              csrf={props.user.csrf}
              id="credential-delete"
              warning="Delete this credential. It is refused while a workspace uses it."
              submit="Delete credential"
            />
          </section>
        </>
      ) : null}
    </Layout>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Workspaces
// ---------------------------------------------------------------------------------------------------------------

export interface WorkspaceRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly mode: 'stored' | 'pass-through' | 'personal';
  readonly instanceId: string;
  readonly instanceName?: string | undefined;
  readonly credentialId?: string | undefined;
  readonly credentialName?: string | undefined;
  readonly role: 'operator' | 'seller';
  readonly groups: readonly string[];
  readonly customerData: boolean;
  readonly accounting: boolean;
  readonly writes: boolean;
  readonly writesExperimental: boolean;
  readonly approvalPolicy: 'panel' | 'client';
  readonly locale?: string | undefined;
  readonly quotas?: QuotaValues | undefined;
  readonly createdAt: number;
}

const MODE_WORDS: Readonly<Record<WorkspaceRow['mode'], string>> = {
  stored: 'Stored key',
  'pass-through': 'Pass-through',
  personal: 'Personal keys',
};

export function WorkspacesPage(
  props: Common & { readonly items: readonly WorkspaceRow[]; readonly next: string | null },
): Child {
  return (
    <Layout title="Workspaces" user={props.user} current="/admin/workspaces" flash={props.flash}>
      <PageHeader
        title="Workspaces"
        lead="A workspace is one connection people open from their AI client."
        actions={<LinkButton href="/admin/workspaces/new">Add a workspace</LinkButton>}
      />
      <DataTable
        caption="Workspaces"
        rows={props.items}
        next={props.next}
        empty="No workspaces yet."
        columns={[
          {
            header: 'Name',
            cell: (r) => <a href={localHref(`/admin/workspaces/${r.id}`)}>{short(r.name)}</a>,
          },
          { header: 'Slug', cell: (r) => <code>{short(r.slug)}</code> },
          { header: 'Mode', cell: (r) => MODE_WORDS[r.mode] },
          { header: 'Role', cell: (r) => r.role },
          { header: 'Customer data', cell: (r) => yesNo(r.customerData) },
          { header: 'Accounting', cell: (r) => yesNo(r.accounting) },
        ]}
      />
    </Layout>
  );
}

export interface WorkspaceNewProps extends Common {
  readonly instances: readonly Choice[];
  /** The instance chosen in step one, with its shared credentials (the first page of them). */
  readonly selected?: { readonly instance: Choice; readonly credentials: readonly Choice[] } | undefined;
  readonly groupChoices: readonly string[];
  readonly isOwner: boolean;
  readonly passThroughOn: boolean;
}

export function WorkspaceNewPage(props: WorkspaceNewProps): Child {
  const sel = props.selected;
  return (
    <Layout title="Add a workspace" user={props.user} current="/admin/workspaces" flash={props.flash}>
      <PageHeader title="Add a workspace" />
      {props.instances.length === 0 ? (
        <EmptyState>
          Add an <a href="/admin/instances">instance</a> first.
        </EmptyState>
      ) : (
        <QueryForm action="/admin/workspaces/new" label="Choose the instance">
          <SelectField
            name="instance"
            label="Instance"
            required
            value={sel?.instance.id}
            options={props.instances.map((i) => ({ value: i.id, label: short(i.name) }))}
          />
          <Button variant="secondary">{sel === undefined ? 'Continue' : 'Change instance'}</Button>
        </QueryForm>
      )}
      {sel === undefined ? null : (
        <Form action="/admin/workspaces" csrf={props.user.csrf} label="Add a workspace">
          <input type="hidden" name="instanceId" value={sel.instance.id} />
          <p>
            Instance: <strong>{short(sel.instance.name)}</strong>
          </p>
          <TextField
            name="slug"
            label="Slug"
            required
            maxlength={40}
            hint="Part of the address people connect to: lower-case letters, digits and -."
          />
          <TextField name="name" label="Name" required maxlength={200} />
          <SelectField
            name="mode"
            label="Mode"
            required
            options={[
              { value: 'stored', label: 'Stored key: one shared credential below' },
              {
                value: 'pass-through',
                label: props.passThroughOn
                  ? 'Pass-through: each caller sends their own key'
                  : 'Pass-through (turned off on this server)',
              },
              { value: 'personal', label: 'Personal keys: each person adds their own key' },
            ]}
          />
          <SelectField
            name="credentialId"
            label="Credential (stored mode)"
            options={[
              { value: '', label: 'None' },
              ...sel.credentials.map((c) => ({ value: c.id, label: short(c.name) })),
            ]}
          />
          <SelectField
            name="role"
            label="Role (pass-through and personal modes)"
            options={[
              { value: '', label: 'From the credential' },
              { value: 'operator', label: 'Operator' },
              { value: 'seller', label: 'Seller' },
            ]}
          />
          <GroupBoxes choices={props.groupChoices} selected={[]} prefix="new" />
          <Switches isOwner={props.isOwner} customerData={false} accounting={false} prefix="new" />
          <TextField name="locale" label="Locale (optional)" maxlength={6} hint="For example en_US." />
          <Button>Add workspace</Button>
        </Form>
      )}
    </Layout>
  );
}

export interface GrantRow {
  readonly id: string;
  readonly userId: string;
  /** Who it is, when the user still exists. */
  readonly person?: { readonly name: string; readonly email: string; readonly disabled: boolean } | undefined;
  readonly groups: readonly string[];
  readonly customerData: boolean;
  readonly accounting: boolean;
  readonly writes: boolean;
  readonly shopIds?: readonly number[] | undefined;
  readonly quotas?: QuotaValues | undefined;
  readonly createdAt: number;
}

export interface WorkspaceDetailProps extends Common {
  readonly workspace: WorkspaceRow;
  /** `<public url>/w/<slug>/mcp`, shown as text. */
  readonly mcpUrl: string;
  readonly isOwner: boolean;
  readonly deploymentWrites: DeploymentWrites;
  readonly groupChoices: readonly string[];
  readonly grants: readonly GrantRow[];
  readonly nextGrants: string | null;
}

export function WorkspaceDetailPage(props: WorkspaceDetailProps): Child {
  const w = props.workspace;
  const base = `/admin/workspaces/${w.id}`;
  return (
    <Layout
      title={`Workspace ${short(w.name)}`}
      user={props.user}
      current="/admin/workspaces"
      flash={props.flash}
    >
      <PageHeader title={`Workspace ${short(w.name)}`} />
      <Facts
        items={[
          ['Id', id(w.id)],
          ['Slug', <code>{w.slug}</code>],
          ['Address', <code>{props.mcpUrl}</code>],
          ['Mode', MODE_WORDS[w.mode]],
          [
            'Instance',
            <a href={localHref(`/admin/instances/${w.instanceId}`)}>
              {short(w.instanceName ?? w.instanceId)}
            </a>,
          ],
          [
            'Credential',
            w.credentialId === undefined ? (
              'none'
            ) : (
              <a href={localHref(`/admin/credentials/${w.credentialId}`)}>
                {short(w.credentialName ?? w.credentialId)}
              </a>
            ),
          ],
          ['Role', w.role],
          ['Tool groups', groupList(w.groups)],
          ['Customer data', yesNo(w.customerData)],
          ['Accounting', yesNo(w.accounting)],
          ['Writes (experimental)', yesNo(w.writes && w.writesExperimental)],
          ['Write approval', w.approvalPolicy === 'client' ? 'the AI client' : 'the panel'],
          ['Locale', w.locale ?? 'none'],
          ['Added', <Time at={w.createdAt} />],
        ]}
      />
      <section aria-label="Edit this workspace">
        <h2>Edit</h2>
        <Form action={base} csrf={props.user.csrf} label="Edit this workspace">
          <TextField name="name" label="Name" required maxlength={200} value={w.name} />
          <GroupBoxes choices={props.groupChoices} selected={w.groups} prefix="edit" />
          <Switches
            isOwner={props.isOwner}
            customerData={w.customerData}
            accounting={w.accounting}
            prefix="edit"
          />
          <WriteSwitches
            isOwner={props.isOwner}
            prefix="edit"
            deployment={props.deploymentWrites}
            writes={w.writes}
            workspace={{ writesExperimental: w.writesExperimental, approvalPolicy: w.approvalPolicy }}
          />
          <TextField
            name="locale"
            label="Locale"
            maxlength={6}
            value={w.locale}
            hint="For example en_US. Leave empty to keep the current one."
          />
          <Button>Save</Button>
        </Form>
      </section>
      <QuotaForm action={`${base}/quotas`} csrf={props.user.csrf} values={w.quotas} />
      <p>
        <a href={localHref(`${base}/usage`)}>Quota usage</a>
      </p>
      <section aria-label="Grants">
        <h2>Who can use it</h2>
        <p>
          <LinkButton href={`${base}/grants/new`}>Add a person</LinkButton>
        </p>
        <DataTable
          caption="Grants"
          rows={props.grants}
          next={props.nextGrants}
          empty="Nobody has access yet."
          columns={[
            {
              header: 'Person',
              cell: (g) => (
                <a href={localHref(`${base}/grants/${g.id}`)}>
                  {g.person === undefined ? 'unknown user' : short(g.person.name)}
                </a>
              ),
            },
            { header: 'Email', cell: (g) => (g.person === undefined ? '' : short(g.person.email, 80)) },
            { header: 'Groups', cell: (g) => groupList(g.groups) },
            { header: 'Customer data', cell: (g) => yesNo(g.customerData) },
            { header: 'Accounting', cell: (g) => yesNo(g.accounting) },
            { header: 'Writes', cell: (g) => yesNo(g.writes) },
            {
              header: 'Shops',
              cell: (g) => (g.shopIds === undefined ? 'all' : `${g.shopIds.length} allowed`),
            },
          ]}
        />
      </section>
      <section aria-label="Delete this workspace">
        <h2>Delete</h2>
        <DangerForm
          action={`${base}/delete`}
          csrf={props.user.csrf}
          id="workspace-delete"
          warning="Delete this workspace. Every grant on it goes and its device tokens stop working at once."
          submit="Delete workspace"
        />
      </section>
    </Layout>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Grants
// ---------------------------------------------------------------------------------------------------------------

export interface ShopChoiceView {
  readonly id: number;
  /** Upstream text, already cleaned and length-capped by the server. Rendered escaped, as a label only. */
  readonly name: string;
}

/** The shop allowlist input: none for seller workspaces, the list when the workspace's key could read it. */
export type ShopPicker =
  | { readonly kind: 'none' }
  | { readonly kind: 'unavailable'; readonly selected: readonly number[] }
  | {
      readonly kind: 'list';
      readonly shops: readonly ShopChoiceView[];
      readonly selected: readonly number[];
    };

function ShopFields(props: { readonly picker: ShopPicker }): Child {
  const p = props.picker;
  if (p.kind === 'none') return null;
  const listed = p.kind === 'list' ? new Set(p.shops.map((s) => s.id)) : new Set<number>();
  const other = p.selected.filter((n) => !listed.has(n));
  return (
    <fieldset class="field">
      <legend>Shops this person may see</legend>
      <p class="hint">Leave everything empty to allow every shop.</p>
      {p.kind === 'list' ? (
        p.shops.map((s) => (
          <Checkbox
            name="shops"
            id={`shop-${s.id}`}
            value={String(s.id)}
            label={`${s.id} - ${s.name === '' ? '(no name)' : short(s.name, 80)}`}
            checked={p.selected.includes(s.id)}
          />
        ))
      ) : (
        <p class="hint">The shop list could not be loaded from the instance. Enter shop ids by hand below.</p>
      )}
      <TextField
        name="otherShops"
        label={p.kind === 'list' ? 'Other shop ids' : 'Shop ids'}
        maxlength={8000}
        value={other.join(', ')}
        hint="Whole numbers separated by commas or spaces."
      />
    </fieldset>
  );
}

export interface PersonView {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly disabled: boolean;
}

export interface GrantNewProps extends Common {
  readonly deploymentWrites: DeploymentWrites;
  readonly workspace: WorkspaceRow;
  readonly isOwner: boolean;
  readonly groupChoices: readonly string[];
  /** What was searched for (a normalised email), if anything. */
  readonly searched?: string | undefined;
  readonly found?: PersonView | undefined;
  readonly alreadyGranted: boolean;
  readonly picker: ShopPicker;
}

export function GrantNewPage(props: GrantNewProps): Child {
  const w = props.workspace;
  const base = `/admin/workspaces/${w.id}`;
  const person = props.found;
  return (
    <Layout title="Add a person" user={props.user} current="/admin/workspaces" flash={props.flash}>
      <PageHeader title={`Add a person to ${short(w.name)}`} />
      <QueryForm action={`${base}/grants/new`} label="Find a person by email">
        <TextField
          name="email"
          label="Email"
          type="email"
          required
          maxlength={254}
          value={props.searched}
          hint="The exact email address the person was invited with."
        />
        <Button variant="secondary">Search</Button>
      </QueryForm>
      {props.searched === undefined ? null : person === undefined ? (
        <EmptyState>No person with that email.</EmptyState>
      ) : props.alreadyGranted ? (
        <EmptyState>That person already has access to this workspace.</EmptyState>
      ) : (
        <Form action={`${base}/grants`} csrf={props.user.csrf} label="Add this person">
          <input type="hidden" name="userId" value={person.id} />
          <p>
            Adding <strong>{short(person.name)}</strong> ({short(person.email, 80)})
            {person.disabled ? <Badge tone="error">disabled</Badge> : null}
          </p>
          <GroupBoxes choices={props.groupChoices} selected={w.groups} prefix="grant" />
          <Switches isOwner={props.isOwner} customerData={false} accounting={false} prefix="grant" />
          <WriteSwitches
            isOwner={props.isOwner}
            prefix="grant"
            deployment={props.deploymentWrites}
            writes={false}
          />
          <ShopFields picker={props.picker} />
          <Button>Add person</Button>
        </Form>
      )}
    </Layout>
  );
}

export interface GrantEditProps extends Common {
  readonly deploymentWrites: DeploymentWrites;
  readonly workspace: WorkspaceRow;
  readonly grant: GrantRow;
  readonly isOwner: boolean;
  readonly groupChoices: readonly string[];
  readonly picker: ShopPicker;
}

export function GrantEditPage(props: GrantEditProps): Child {
  const w = props.workspace;
  const g = props.grant;
  const base = `/admin/workspaces/${w.id}/grants/${g.id}`;
  return (
    <Layout title="Edit access" user={props.user} current="/admin/workspaces" flash={props.flash}>
      <PageHeader title={`Access to ${short(w.name)}`} />
      <p>
        <a href={localHref(`/admin/workspaces/${w.id}`)}>Back to the workspace</a>
      </p>
      <Facts
        items={[
          ['Person', g.person === undefined ? 'unknown user' : short(g.person.name)],
          ['Email', g.person === undefined ? 'unknown' : short(g.person.email, 80)],
          ['Added', <Time at={g.createdAt} />],
        ]}
      />
      <Form action={base} csrf={props.user.csrf} label="Edit this access">
        <GroupBoxes choices={props.groupChoices} selected={g.groups} prefix="grant" />
        <Switches
          isOwner={props.isOwner}
          customerData={g.customerData}
          accounting={g.accounting}
          prefix="grant"
        />
        <WriteSwitches
          isOwner={props.isOwner}
          prefix="grant"
          deployment={props.deploymentWrites}
          writes={g.writes}
        />
        <ShopFields picker={props.picker} />
        <Button>Save</Button>
      </Form>
      <QuotaForm
        action={`${base}/quotas`}
        csrf={props.user.csrf}
        values={g.quotas}
        grant={{ defaults: w.quotas }}
      />
      <section aria-label="Remove this access">
        <h2>Remove</h2>
        <DangerForm
          action={`${base}/delete`}
          csrf={props.user.csrf}
          id="grant-delete"
          warning="Remove this person from the workspace. Their device tokens for it stop working at once."
          submit="Remove access"
        />
      </section>
    </Layout>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Entry points: HTML strings
// ---------------------------------------------------------------------------------------------------------------

export const resourcePages = {
  instances: (p: Parameters<typeof InstancesPage>[0]): string => renderPage(<InstancesPage {...p} />),
  instanceNew: (p: Parameters<typeof InstanceNewPage>[0]): string => renderPage(<InstanceNewPage {...p} />),
  instanceDetail: (p: Parameters<typeof InstanceDetailPage>[0]): string =>
    renderPage(<InstanceDetailPage {...p} />),
  credentials: (p: Parameters<typeof CredentialsPage>[0]): string => renderPage(<CredentialsPage {...p} />),
  credentialNew: (p: Parameters<typeof CredentialNewPage>[0]): string =>
    renderPage(<CredentialNewPage {...p} />),
  credentialDetail: (p: Parameters<typeof CredentialDetailPage>[0]): string =>
    renderPage(<CredentialDetailPage {...p} />),
  workspaces: (p: Parameters<typeof WorkspacesPage>[0]): string => renderPage(<WorkspacesPage {...p} />),
  workspaceNew: (p: WorkspaceNewProps): string => renderPage(<WorkspaceNewPage {...p} />),
  workspaceDetail: (p: WorkspaceDetailProps): string => renderPage(<WorkspaceDetailPage {...p} />),
  grantNew: (p: GrantNewProps): string => renderPage(<GrantNewPage {...p} />),
  grantEdit: (p: GrantEditProps): string => renderPage(<GrantEditPage {...p} />),
} as const;
