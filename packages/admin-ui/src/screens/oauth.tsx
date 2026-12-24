// SPDX-License-Identifier: Apache-2.0
/** @jsxImportSource hono/jsx */
// OAuth screens (ADR-0023, P5-07): the consent page, the fixed error pages and the admin "Connected apps" screen.
// Pure rendering. The name a client gives itself is attacker-controlled text: it is shown as plain escaped text, never a
// link or an image, always next to what was verified about it, and (defence in depth, the server already does it) is
// sanitised again here.
import type { JSX } from 'hono/jsx/jsx-runtime';
import { renderPage } from '../auth-pages.tsx';
import {
  Badge,
  Button,
  Checkbox,
  DangerForm,
  DataTable,
  Facts,
  Form,
  Layout,
  type LayoutUser,
  nextHref,
  PageHeader,
  type PanelRole,
  Time,
} from '../components.tsx';
import type { FlashMessage } from '../flash.ts';

// ---------------------------------------------------------------------------------------------------------------
// Shared text rules

const NAME_MAX = 60;
const UNNAMED = 'Unnamed client';

/**
 * A client's self-chosen name, made safe to show: control, format and bidirectional characters removed, white space
 * collapsed, at most 60 characters. Empty or missing gives "Unnamed client".
 */
export function sanitizeClientName(name: string | undefined): string {
  if (name === undefined) return UNNAMED;
  const clean = name
    // Controls, format characters (bidi overrides and isolates, zero-width, tag characters), line and paragraph
    // separators, then any white space run to one space.
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (clean === '') return UNNAMED;
  const chars = Array.from(clean);
  return chars.length > NAME_MAX ? `${chars.slice(0, NAME_MAX - 1).join('')}…` : clean;
}

/** Host or scheme text, same hygiene, longer cap (a host is at most 253 characters). */
const plain = (text: string, max = 253): string => {
  const clean = text
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  const chars = Array.from(clean);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : clean;
};

const cap = (text: string, max = 80): string => {
  const chars = Array.from(plain(text, 10_000));
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
};

/** `<name> (from <host>)` for a verified client and `<name> (not verified)` for one that is not. Plain text. */
export function oauthClientLabel(c: {
  readonly name?: string | undefined;
  readonly verifiedHost?: string | undefined;
  readonly kind: 'cimd' | 'dcr';
}): string {
  const name = sanitizeClientName(c.name);
  return c.kind === 'cimd' && c.verifiedHost !== undefined
    ? `${name} (from ${plain(c.verifiedHost)})`
    : `${name} (not verified)`;
}

// ---------------------------------------------------------------------------------------------------------------
// Consent

export interface ConsentPageProps {
  /** The longest the approval can last, in days (the device's lifetime). */
  readonly days: number;
  readonly client: {
    readonly name?: string;
    readonly verified: { readonly kind: 'cimd'; readonly host: string } | { readonly kind: 'dcr' };
  };
  readonly returnTo: { readonly kind: 'web' | 'loopback' | 'native'; readonly label: string };
  readonly workspace: { readonly name: string; readonly slug: string; readonly role: 'operator' | 'seller' };
  /** Effective tool groups of the person's grant. */
  readonly groups: readonly string[];
  readonly customerData: boolean;
  readonly accounting: boolean;
  /** Operator grant narrowed to some shops. */
  readonly shopsNarrowed: boolean;
  readonly person: { readonly name: string; readonly email: string };
  /** The signed-in person's role, for the page frame with its sign-out button. */
  readonly role: PanelRole;
  /**
   * The app asked for `mirakl:write` and the grant, workspace and deployment all allow writes (ADR-0024): the page
   * shows an UNTICKED box. Consent is never remembered, so the box is unticked every time.
   */
  readonly offerWrites?: boolean;
  /** The authorize URL the page was asked for: signing out here returns to it after the next sign-in. */
  readonly signOutReturn?: string;
  /** POST fields: `_csrf` (the panel's field), `request`, `decision` = `approve` | `deny`. */
  readonly form: { readonly action: string; readonly csrf: string; readonly request: string };
}

/** Name of the hidden field that carries the sealed authorization request. */
export const REQUEST_FIELD = 'request';
/** Name of the decision buttons. */
export const DECISION_FIELD = 'decision';
/** Name of the unticked "also allow changes" box. */
export const WRITES_FIELD = 'allow_writes';

function returnsTo(r: ConsentPageProps['returnTo']): string {
  const label = plain(r.label);
  if (r.kind === 'loopback') return 'an app on this computer';
  if (r.kind === 'native') return `an app on this device (${label})`;
  return label;
}

export function ConsentPage(props: ConsentPageProps): JSX.Element {
  const { client, workspace: ws } = props;
  const name = sanitizeClientName(client.name);
  const verified = client.verified;
  return (
    <Layout
      title="Allow access"
      user={{
        name: props.person.name,
        role: props.role,
        csrf: props.form.csrf,
        signOutReturn: props.signOutReturn,
      }}
    >
      <PageHeader title="Allow an app to use this workspace?" />
      <section class="card consent-client" aria-labelledby="consent-client-h">
        <h2 id="consent-client-h" class="visually-label">
          The app asking
        </h2>
        {verified.kind === 'cimd' ? (
          <>
            <p class="consent-host">{plain(verified.host)}</p>
            <p class="consent-name">
              {name} <span class="muted">from {plain(verified.host)}</span>
            </p>
            <p class="hint">
              The address above was checked: the app's description was read from it. The name is whatever the
              app calls itself.
            </p>
          </>
        ) : (
          <>
            <p class="consent-name consent-name-dcr">{name}</p>
            <p class="flash flash-error consent-warning" role="note">
              Registered on this server, not verified. Anyone could have registered an app with this name.
              Approve only if you just started this from an app you trust.
            </p>
          </>
        )}
      </section>
      <Facts
        items={[
          ['It will return to', returnsTo(props.returnTo)],
          [
            'Workspace',
            <>
              {cap(ws.name)} <code>{plain(ws.slug, 80)}</code>
            </>,
          ],
          ['Your role there', ws.role],
          [
            'Tool groups',
            props.groups.length === 0 ? 'none' : props.groups.map((g) => cap(g, 40)).join(', '),
          ],
          ['Customer data', props.customerData ? 'included' : 'not included'],
          ['Accounting', props.accounting ? 'included' : 'not included'],
          ...(props.shopsNarrowed
            ? ([['Shops', 'Only the shops your access is limited to.']] as const)
            : ([] as const)),
          [
            'Signed in as',
            <>
              {cap(props.person.name)} <span class="muted">({cap(props.person.email, 120)})</span>
            </>,
          ],
        ]}
      />
      <p>It can do everything your access to this workspace allows, until you revoke it in your account.</p>
      <p>The connection lasts at most {props.days} days. After that you approve it again.</p>
      <Form action={props.form.action} csrf={props.form.csrf} label="Your decision">
        <input type="hidden" name={REQUEST_FIELD} value={props.form.request} />
        {props.offerWrites === true ? (
          <Checkbox
            name={WRITES_FIELD}
            value="1"
            label="Also allow changes (experimental writes, each approved by you)"
            hint="Off unless you tick it, every time. Writes are unverified on a real Mirakl instance. The app can only propose a change; you approve each one separately and can revoke the app at any time."
          />
        ) : null}
        <div class="actions">
          <Button name={DECISION_FIELD} value="approve">
            Approve
          </Button>
          <Button name={DECISION_FIELD} value="deny" variant="secondary">
            Deny
          </Button>
        </div>
      </Form>
    </Layout>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Error pages

export type OAuthPageError =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_redirect_uri'
  | 'client_disabled'
  | 'dcr_disabled'
  | 'request_expired'
  | 'access_denied'
  | 'device_cap'
  | 'oauth_disabled'
  | 'rate_limited';

export const OAUTH_ERROR_CODES: readonly OAuthPageError[] = Object.freeze([
  'invalid_request',
  'invalid_client',
  'invalid_redirect_uri',
  'client_disabled',
  'dcr_disabled',
  'request_expired',
  'access_denied',
  'device_cap',
  'oauth_disabled',
  'rate_limited',
]);

const ERROR_COPY: Readonly<Record<OAuthPageError, { readonly title: string; readonly text: string }>> = {
  invalid_request: {
    title: 'This link is not valid',
    text: 'The link the app opened is malformed. Nothing was shared. Go back to the app and try connecting again.',
  },
  invalid_client: {
    title: 'The app could not be verified',
    text: 'The app could not be verified, or its description could not be read. Nothing was shared. Try again later, or ask whoever runs this server.',
  },
  invalid_redirect_uri: {
    title: 'The app asked to return to an address it has not registered',
    text: 'For your safety nothing was shared and you were not sent back to the app. Go back to the app and try again.',
  },
  client_disabled: {
    title: 'This app is switched off',
    text: 'An admin of this server has disabled this app. Ask an admin if you need it.',
  },
  dcr_disabled: {
    title: 'Self-registered apps are not allowed',
    text: 'This server does not accept apps that register themselves right now. Ask an owner of this server.',
  },
  request_expired: {
    title: 'This form expired',
    text: 'The consent form is only valid for a few minutes. Nothing was shared. Start again from the app.',
  },
  access_denied: {
    title: 'You do not have access to this workspace',
    text: 'Nothing was shared. Ask an admin of this server for access, or go back to the app.',
  },
  device_cap: {
    title: 'You have reached the limit of 10 devices',
    text: 'Nothing was shared. Revoke a device you no longer use, then try again from the app.',
  },
  oauth_disabled: {
    title: 'Connecting apps this way is off',
    text: 'This server does not offer sign-in for apps. Use a device token from the connect page instead.',
  },
  rate_limited: {
    title: 'Too many attempts',
    text: 'Wait a minute, then try again from the app.',
  },
};

/** Where an error page may send the person back to: the app's registered address, with the RFC 6749 error fields. */
export interface OAuthReturnLink {
  readonly href: string;
  /** What the person sees: the host, "this computer" or the scheme. */
  readonly label: string;
}

export function OAuthErrorPage(props: {
  readonly code: OAuthPageError;
  readonly returnTo?: OAuthReturnLink | undefined;
  /** The signed-in person, when there is one: the page offers sign-out. */
  readonly user?: LayoutUser | undefined;
}): JSX.Element {
  // An unknown code (a caller's mistake) falls back to the generic one rather than echoing anything.
  const copy = ERROR_COPY[props.code] ?? ERROR_COPY.invalid_request;
  return (
    <Layout title={copy.title} user={props.user}>
      <PageHeader title={copy.title} />
      <p>{copy.text}</p>
      {props.code === 'device_cap' ? (
        <p>
          <a class="button" href="/account/devices">
            Go to my devices
          </a>
        </p>
      ) : (
        <p>
          <a href="/">Back to the start</a>
        </p>
      )}
      {props.returnTo === undefined ? null : (
        <p>
          <a class="button" href={props.returnTo.href} rel="noreferrer">
            Return to {props.returnTo.label}
          </a>
        </p>
      )}
    </Layout>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// /admin/oauth

export interface OAuthClientRow {
  readonly id: string;
  readonly kind: 'cimd' | 'dcr';
  readonly name?: string;
  readonly verifiedHost?: string;
  readonly redirectHosts: readonly string[];
  readonly liveDevices: number;
  readonly lastUsedAt?: number;
  readonly createdAt: number;
  readonly disabledAt?: number;
}

export interface OAuthAdminProps {
  readonly user: LayoutUser;
  readonly flash?: FlashMessage | null | undefined;
  readonly clients: readonly OAuthClientRow[];
  /** Keyset cursor of the next page. */
  readonly next?: string;
  /** Only owners can change the switch. */
  readonly dcr: { readonly on: boolean; readonly canChange: boolean };
  /** Refusals of the last 24 hours, by kind. */
  readonly refusals: readonly { readonly action: string; readonly count: number }[];
  /** `MB_OAUTH_CLIENT_HOSTS`, shown read-only. */
  readonly clientHostsAllowlist?: readonly string[];
}

const OAUTH = '/admin/oauth';

function DcrSection(props: { readonly dcr: OAuthAdminProps['dcr']; readonly csrf: string }): JSX.Element {
  const { dcr } = props;
  return (
    <section class="card" aria-labelledby="dcr-h">
      <h2 id="dcr-h">Self-registered apps (DCR)</h2>
      <p>
        Status: <Badge tone={dcr.on ? 'error' : 'ok'}>{dcr.on ? 'on' : 'off'}</Badge>
      </p>
      <p>
        When on, any app can register itself with a name of its own choosing, and people may be asked to
        approve it. Anyone can register an app name, including one that looks like a well-known app. Leave it
        off unless you need an app that cannot identify itself by an address.
      </p>
      {dcr.canChange ? (
        <Form action={`${OAUTH}/dcr`} csrf={props.csrf} label="Self-registered apps">
          <Button name="dcr" value={dcr.on ? 'off' : 'on'} variant={dcr.on ? 'secondary' : 'danger'}>
            {dcr.on ? 'Turn off' : 'Turn on'}
          </Button>
        </Form>
      ) : (
        <p class="muted">Only an owner can change this.</p>
      )}
    </section>
  );
}

export function OAuthAdminPage(props: OAuthAdminProps): JSX.Element {
  const csrf = props.user.csrf;
  const next = nextHref(OAUTH, {}, props.next);
  return (
    <Layout title="Connected apps" user={props.user} current={OAUTH} flash={props.flash}>
      <PageHeader
        title="Connected apps"
        lead="The apps people have connected to this server with OAuth. Disabling an app revokes all its devices and refuses new connections."
      />
      <DataTable
        caption="OAuth apps"
        rows={props.clients}
        next={next}
        empty="No app has connected yet. Apps appear here after someone approves them."
        columns={[
          {
            header: 'App',
            cell: (c: OAuthClientRow) => oauthClientLabel(c),
          },
          {
            header: 'Kind',
            cell: (c) =>
              c.kind === 'cimd' ? (
                <Badge tone="info">verified address</Badge>
              ) : (
                <Badge tone="muted">self-registered</Badge>
              ),
          },
          {
            header: 'Returns to',
            cell: (c) =>
              c.redirectHosts.length === 0 ? 'none' : c.redirectHosts.map((h) => plain(h)).join(', '),
          },
          { header: 'Live devices', cell: (c) => String(c.liveDevices) },
          {
            header: 'Last used',
            cell: (c) => (c.lastUsedAt === undefined ? 'never' : <Time at={c.lastUsedAt} />),
          },
          { header: 'Added', cell: (c) => <Time at={c.createdAt} /> },
          {
            header: 'Status',
            cell: (c) =>
              c.disabledAt === undefined ? (
                <Badge tone="ok">enabled</Badge>
              ) : (
                <Badge tone="muted">disabled</Badge>
              ),
          },
          {
            header: 'Action',
            cell: (c) =>
              c.disabledAt === undefined ? (
                <DangerForm
                  action={`${OAUTH}/clients/${encodeURIComponent(c.id)}/disable`}
                  csrf={csrf}
                  id={`disable-${c.id}`}
                  warning="Disable this app. All its devices are revoked and it stops working at once."
                  submit="Disable"
                />
              ) : (
                <Form
                  action={`${OAUTH}/clients/${encodeURIComponent(c.id)}/enable`}
                  csrf={csrf}
                  label="Enable this app"
                >
                  <Button variant="secondary">Enable</Button>
                </Form>
              ),
          },
        ]}
      />
      <p class="hint">Changing an app asks you to sign in again.</p>
      <DcrSection dcr={props.dcr} csrf={csrf} />
      <section aria-labelledby="hosts-h">
        <h2 id="hosts-h">Allowed app addresses</h2>
        {props.clientHostsAllowlist === undefined || props.clientHostsAllowlist.length === 0 ? (
          <p>
            Any public host may describe an app. Set <code>MB_OAUTH_CLIENT_HOSTS</code> to limit them.
          </p>
        ) : (
          <>
            <p>
              Only these hosts may describe an app (<code>MB_OAUTH_CLIENT_HOSTS</code>, set where the server
              runs):
            </p>
            <ul>
              {props.clientHostsAllowlist.map((h) => (
                <li>
                  <code>{plain(h)}</code>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      <section aria-labelledby="refusals-h">
        <h2 id="refusals-h">Refusals in the last 24 hours</h2>
        <DataTable
          caption="Refusals by kind"
          rows={props.refusals}
          empty="No refusals in the last 24 hours."
          columns={[
            {
              header: 'Kind',
              cell: (r: { action: string; count: number }) => <code>{plain(r.action, 80)}</code>,
            },
            { header: 'Count', cell: (r) => String(r.count) },
          ]}
        />
      </section>
    </Layout>
  );
}

export const oauthPages = {
  consent: (p: ConsentPageProps): string => renderPage(<ConsentPage {...p} />),
  error: (p: {
    readonly code: OAuthPageError;
    readonly returnTo?: OAuthReturnLink | undefined;
    readonly user?: LayoutUser | undefined;
  }): string => renderPage(<OAuthErrorPage {...p} />),
  admin: (p: OAuthAdminProps): string => renderPage(<OAuthAdminPage {...p} />),
};

/** The consent page as a full document. */
export const consentPage = oauthPages.consent;
/** An OAuth error page as a full document. */
export const oauthErrorPage = oauthPages.error;
/** The `/admin/oauth` screen as a full document. */
export const oauthAdminPage = oauthPages.admin;
