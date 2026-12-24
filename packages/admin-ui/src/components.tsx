// SPDX-License-Identifier: Apache-2.0
/** @jsxImportSource hono/jsx */
// Panel components (P4-03). Server-rendered Hono JSX: every string goes through Hono's auto-escaping. Never use `raw()`,
// the `html` helper or `dangerouslySetInnerHTML` here (a test fails if they appear). Accessibility: landmarks, a skip
// link, labelled controls, errors tied to their field, captions on tables, focus styles and 44 px targets in the
// stylesheet. Nothing needs JavaScript.
import type { Child } from 'hono/jsx';
import type { JSX } from 'hono/jsx/jsx-runtime';
import { ASSETS, assetHref } from './assets.ts';
import type { FlashMessage } from './flash.ts';
import { localHref } from './href.ts';

export { localHref };

/** Roles, lowest first. */
export type PanelRole = 'member' | 'admin' | 'owner';
export const ROLE_RANK: Readonly<Record<PanelRole, number>> = Object.freeze({
  member: 1,
  admin: 2,
  owner: 3,
});

/** Who is looking at the page. */
export interface LayoutUser {
  readonly name: string;
  readonly role: PanelRole;
  /** The session's CSRF token, embedded in every form (sign-out included). */
  readonly csrf: string;
  /** Where signing out leads back to after the next sign-in (the consent page only). */
  readonly signOutReturn?: string | undefined;
}

/** Form field that carries the CSRF token of every POST form. */
export const CSRF_FIELD = '_csrf';

/** One entry of the main navigation. Screens add theirs here. */
export interface NavItem {
  readonly href: string;
  readonly label: string;
  /** Least role that sees the entry (the route checks again). */
  readonly minRole: PanelRole;
}

export const NAV_ITEMS: readonly NavItem[] = Object.freeze([
  { href: '/admin/instances', label: 'Instances', minRole: 'admin' },
  { href: '/admin/credentials', label: 'Credentials', minRole: 'admin' },
  { href: '/admin/workspaces', label: 'Workspaces', minRole: 'admin' },
  { href: '/admin/users', label: 'Users', minRole: 'admin' },
  { href: '/admin/tokens', label: 'Tokens', minRole: 'admin' },
  { href: '/admin/audit', label: 'Audit', minRole: 'admin' },
  { href: '/admin/usage', label: 'Usage', minRole: 'admin' },
  { href: '/admin/oauth', label: 'Connected apps', minRole: 'admin' },
  { href: '/account', label: 'Connect', minRole: 'member' },
  { href: '/account/approvals', label: 'Approvals', minRole: 'member' },
  { href: '/account/devices', label: 'My devices', minRole: 'member' },
  { href: '/account/keys', label: 'My keys', minRole: 'member' },
  { href: '/account/sessions', label: 'My sessions', minRole: 'member' },
]);

// ---------------------------------------------------------------------------------------------------------------
// Document and layout
// ---------------------------------------------------------------------------------------------------------------

/** `<html>` with the stylesheet and the optional script (both same-origin, hashed, with SRI). */
export function Document(props: { readonly title: string; readonly children?: Child }): JSX.Element {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex, nofollow" />
        <meta name="color-scheme" content="light dark" />
        <title>{`${props.title} - mirakl-bridge`}</title>
        <link rel="stylesheet" href={assetHref(ASSETS.css)} integrity={ASSETS.css.integrity} />
        <script src={assetHref(ASSETS.js)} integrity={ASSETS.js.integrity} defer></script>
      </head>
      <body>{props.children}</body>
    </html>
  );
}

export interface LayoutProps {
  /** Document title (also the default heading source for screens: pass the same text to `PageHeader`). */
  readonly title: string;
  /** Signed-in person; omitted on sign-in and error pages shown to anyone. */
  readonly user?: LayoutUser | undefined;
  /** `href` of the current page (marked in the nav). */
  readonly current?: string | undefined;
  readonly flash?: FlashMessage | null | undefined;
  readonly children?: Child;
}

/** The page frame: skip link, header with role-aware nav, main landmark (with the flash), footer with sign-out. */
export function Layout(props: LayoutProps): JSX.Element {
  const user = props.user;
  return (
    <Document title={props.title}>
      <a class="skip-link" href="#main">
        Skip to content
      </a>
      <header class="site-header">
        <div class="bar">
          <a class="brand" href={user ? '/' : '/auth/sign-in'}>
            mirakl-bridge
          </a>
          {user ? <Nav user={user} current={props.current} /> : null}
        </div>
      </header>
      <main id="main" tabindex={-1}>
        {props.flash ? <Flash message={props.flash} /> : null}
        {props.children}
      </main>
      <footer class="site-footer">
        <div class="bar">
          {user ? (
            <>
              <span>
                Signed in as <strong>{user.name}</strong> ({user.role})
              </span>
              <SignOut csrf={user.csrf} returnTo={user.signOutReturn} />
            </>
          ) : (
            <span>mirakl-bridge</span>
          )}
        </div>
      </footer>
    </Document>
  );
}

/** Main navigation: the entries the role may see. */
export function Nav(props: {
  readonly user: LayoutUser;
  readonly current?: string | undefined;
}): JSX.Element {
  const rank = ROLE_RANK[props.user.role];
  return (
    <nav class="nav" aria-label="Main">
      <ul>
        {NAV_ITEMS.filter((item) => rank >= ROLE_RANK[item.minRole]).map((item) => (
          <li>
            <a href={localHref(item.href)} aria-current={item.href === props.current ? 'page' : undefined}>
              {item.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Title, optional lead text and optional actions (links or forms) of a page. Renders the page's one `<h1>`. */
export function PageHeader(props: {
  readonly title: string;
  readonly lead?: string | undefined;
  readonly actions?: Child;
}): JSX.Element {
  return (
    <div class="page-header">
      <h1>{props.title}</h1>
      {props.lead ? <p class="lead">{props.lead}</p> : null}
      {props.actions ? <div class="page-actions">{props.actions}</div> : null}
    </div>
  );
}

export function Flash(props: { readonly message: FlashMessage }): JSX.Element {
  const { kind, text } = props.message;
  return (
    <div class={`flash flash-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      {text}
    </div>
  );
}

/** Sign out of this browser (`POST /auth/sign-out`). */
export function SignOut(props: {
  readonly csrf: string;
  readonly returnTo?: string | undefined;
}): JSX.Element {
  return (
    <Form action="/auth/sign-out" csrf={props.csrf}>
      {props.returnTo === undefined ? null : <input type="hidden" name="return" value={props.returnTo} />}
      <button type="submit" class="button button-secondary">
        Sign out
      </button>
    </Form>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------------------------------------------

export interface FormProps {
  /** Same-origin path. */
  readonly action: string;
  /** The person's CSRF token: every POST form carries it. */
  readonly csrf: string;
  readonly label?: string;
  /** Question for the optional script to ask before posting (a dangerous form; see `DangerForm`). */
  readonly confirmPrompt?: string;
  readonly children?: Child;
}

/** A POST form (urlencoded) with the CSRF hidden field. The only way screens build forms that change something. */
export function Form(props: FormProps): JSX.Element {
  return (
    <form
      method="post"
      action={localHref(props.action)}
      aria-label={props.label}
      data-confirm={props.confirmPrompt}
    >
      <input type="hidden" name={CSRF_FIELD} value={props.csrf} />
      {props.children}
    </form>
  );
}

/**
 * A GET form (filters, pickers): no CSRF token because it changes nothing. Its fields end up in the URL, so never put a
 * secret in one.
 */
export function QueryForm(props: {
  readonly action: string;
  readonly label: string;
  readonly children?: Child;
}): JSX.Element {
  return (
    <form method="get" action={localHref(props.action)} aria-label={props.label} class="query-form">
      {props.children}
    </form>
  );
}

export interface FieldProps {
  /** Unique on the page; the control's `id` and `name`. */
  readonly name: string;
  readonly label: string;
  readonly hint?: string | undefined;
  /** Validation message for this field (shown above the control, announced with it). */
  readonly error?: string | undefined;
  readonly type?: 'text' | 'email' | 'number' | 'url' | 'password';
  readonly value?: string | number | undefined;
  readonly required?: boolean;
  readonly autocomplete?: string;
  readonly inputmode?: 'text' | 'numeric' | 'email' | 'url';
  readonly maxlength?: number;
  readonly min?: number;
  readonly max?: number;
  readonly spellcheck?: boolean;
}

const describedBy = (name: string, hint: unknown, error: unknown): string | undefined => {
  const ids = [hint ? `${name}-hint` : null, error ? `${name}-error` : null].filter((x) => x !== null);
  return ids.length > 0 ? ids.join(' ') : undefined;
};

/** Label, hint and error shared by every field control. A required field says so in text, not only by colour. */
function FieldFrame(props: {
  readonly name: string;
  readonly label: string;
  readonly hint?: string | undefined;
  readonly error?: string | undefined;
  readonly required?: boolean | undefined;
  readonly children?: Child;
}): JSX.Element {
  return (
    <div class="field">
      <label for={props.name}>
        {props.label}
        {props.required ? <span class="required"> (required)</span> : null}
      </label>
      {props.hint ? (
        <p class="hint" id={`${props.name}-hint`}>
          {props.hint}
        </p>
      ) : null}
      {props.error ? (
        <p class="error" id={`${props.name}-error`}>
          {props.error}
        </p>
      ) : null}
      {props.children}
    </div>
  );
}

export function TextField(props: FieldProps): JSX.Element {
  const secret = props.type === 'password';
  return (
    <FieldFrame {...props}>
      <input
        id={props.name}
        name={props.name}
        type={props.type ?? 'text'}
        // A password field is never given a value, whatever the caller passes: a secret is never put back in a page.
        value={props.value === undefined || secret ? undefined : String(props.value)}
        required={props.required}
        autocomplete={secret ? 'off' : props.autocomplete}
        inputmode={props.inputmode}
        maxlength={props.maxlength}
        min={props.min}
        max={props.max}
        spellcheck={secret ? false : props.spellcheck}
        autocapitalize={secret ? 'off' : undefined}
        aria-invalid={props.error ? 'true' : undefined}
        aria-describedby={describedBy(props.name, props.hint, props.error)}
      />
    </FieldFrame>
  );
}

export interface SelectFieldProps
  extends Omit<
    FieldProps,
    'type' | 'autocomplete' | 'inputmode' | 'maxlength' | 'min' | 'max' | 'spellcheck'
  > {
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

export function SelectField(props: SelectFieldProps): JSX.Element {
  return (
    <FieldFrame {...props}>
      <select
        id={props.name}
        name={props.name}
        required={props.required}
        aria-invalid={props.error ? 'true' : undefined}
        aria-describedby={describedBy(props.name, props.hint, props.error)}
      >
        {props.options.map((o) => (
          <option value={o.value} selected={props.value !== undefined && String(props.value) === o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </FieldFrame>
  );
}

export interface CheckboxProps {
  readonly name: string;
  /** Distinguishes several boxes with one `name`. */
  readonly id?: string;
  readonly label: Child;
  readonly value?: string;
  readonly checked?: boolean;
  readonly required?: boolean;
  readonly hint?: string;
}

export function Checkbox(props: CheckboxProps): JSX.Element {
  const id = props.id ?? props.name;
  return (
    <div class="check">
      <input
        type="checkbox"
        id={id}
        name={props.name}
        value={props.value ?? '1'}
        checked={props.checked}
        required={props.required}
        aria-describedby={props.hint ? `${id}-hint` : undefined}
      />
      <label for={id}>{props.label}</label>
      {props.hint ? (
        <span class="hint" id={`${id}-hint`}>
          {props.hint}
        </span>
      ) : null}
    </div>
  );
}

export function Button(props: {
  readonly children?: Child;
  readonly variant?: 'primary' | 'secondary' | 'danger';
  readonly type?: 'submit' | 'button';
  /** Name and value this button posts (a secondary action of the same form). */
  readonly name?: string;
  readonly value?: string;
}): JSX.Element {
  const variant = props.variant ?? 'primary';
  return (
    <button
      type={props.type ?? 'submit'}
      {...(props.name === undefined ? {} : { name: props.name })}
      {...(props.value === undefined ? {} : { value: props.value })}
      class={variant === 'primary' ? 'button' : `button button-${variant}`}
    >
      {props.children}
    </button>
  );
}

/** A link styled as a button (navigation, never an action: a GET changes nothing). */
export function LinkButton(props: {
  readonly href: string;
  readonly variant?: 'primary' | 'secondary';
  readonly children?: Child;
}): JSX.Element {
  return (
    <a
      class={props.variant === 'secondary' ? 'button button-secondary' : 'button'}
      href={localHref(props.href)}
    >
      {props.children}
    </a>
  );
}

/** Field a dangerous form must carry (`confirm=yes`). The handler checks it and answers an error without it. */
export const CONFIRM_FIELD = 'confirm';

/**
 * A dangerous action (delete, revoke, erase). Without JavaScript the person must tick a required box that says what
 * will happen; with the optional script the browser also asks once more. The form posts `confirm=yes` and the handler
 * refuses a request without it, so the box is not decoration.
 */
export function DangerForm(props: {
  readonly action: string;
  readonly csrf: string;
  /** What the action does, in one sentence ("Revoke this token. Clients using it stop working at once."). */
  readonly warning: string;
  /** Button text. */
  readonly submit: string;
  /** Distinguishes several danger forms on one page (the checkbox id). */
  readonly id: string;
  readonly children?: Child;
}): JSX.Element {
  return (
    <Form action={props.action} csrf={props.csrf} confirmPrompt={props.warning}>
      {props.children}
      <div class="check confirm-check">
        <input type="checkbox" id={`${props.id}-confirm`} name={CONFIRM_FIELD} value="yes" required />
        <label for={`${props.id}-confirm`}>{props.warning}</label>
      </div>
      <Button variant="danger">{props.submit}</Button>
    </Form>
  );
}

/**
 * Text shown once (a new device token): selectable, with a copy button the optional script reveals when the clipboard
 * API is there. Pages that show it are `no-store`, and the value must never be put in a URL or a flash.
 */
export function SecretOnce(props: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
}): JSX.Element {
  return (
    <div class="field secret secret-once">
      <p>
        <strong id={`${props.id}-label`}>{props.label}</strong>
      </p>
      <p>
        <code id={props.id}>{props.value}</code>
      </p>
      <p class="hint">Shown once. Copy it now: it cannot be shown again.</p>
      <p class="copy-row">
        <button type="button" class="button button-secondary" data-copy={props.id} hidden>
          Copy
        </button>
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------------------------------------------

/** Query parameter that carries the keyset cursor (ADR-0022: `after`, never offsets). */
export const CURSOR_PARAM = 'after';

/**
 * Link to the next page of a keyset-paged list: `path` with `query` (filters, no cursor) and the cursor, all encoded by
 * `URLSearchParams`. Null when there is no further page.
 */
export function nextHref(
  path: string,
  query: Readonly<Record<string, string | undefined>>,
  cursor: string | null | undefined,
): string | null {
  if (cursor === null || cursor === undefined || cursor === '') return null;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query))
    if (v !== undefined && v !== '' && k !== CURSOR_PARAM) params.set(k, v);
  params.set(CURSOR_PARAM, cursor);
  return `${localHref(path)}?${params.toString()}`;
}

/** The "next page" link of a keyset-paged list. There is no previous link: lists start at the top. */
export function Pager(props: { readonly label: string; readonly next: string | null }): JSX.Element | null {
  if (props.next === null) return null;
  return (
    <nav class="pager" aria-label={props.label}>
      <a class="button button-secondary" href={localHref(props.next)} rel="next">
        Next page
      </a>
    </nav>
  );
}

export interface Column<T> {
  readonly header: string;
  readonly cell: (row: T) => Child;
}

export interface DataTableProps<T> {
  readonly caption: string;
  readonly columns: readonly Column<T>[];
  readonly rows: readonly T[];
  /** Shown instead of the table when there are no rows. */
  readonly empty: Child;
  /** Next-page link (from `nextHref`), or null. */
  readonly next?: string | null;
}

/**
 * A table with a caption and column headers; scrolls sideways on narrow screens. With no rows it shows the empty state
 * instead. With a `next` link it adds the pager.
 */
export function DataTable<T>(props: DataTableProps<T>): JSX.Element {
  if (props.rows.length === 0) return <EmptyState>{props.empty}</EmptyState>;
  return (
    <>
      <section class="table-wrap" aria-label={props.caption} tabindex={0}>
        <table>
          <caption>{props.caption}</caption>
          <thead>
            <tr>
              {props.columns.map((col) => (
                <th scope="col">{col.header}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {props.rows.map((row) => (
              <tr>
                {props.columns.map((col) => (
                  <td>{col.cell(row)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <Pager label={`${props.caption} pages`} next={props.next ?? null} />
    </>
  );
}

/** What a list shows when it is empty: one sentence, optionally with the next step as a link or button. */
export function EmptyState(props: { readonly children?: Child }): JSX.Element {
  return <div class="empty-state">{props.children}</div>;
}

/** Description list for detail pages. */
export function Facts(props: { readonly items: readonly (readonly [string, Child])[] }): JSX.Element {
  return (
    <dl class="facts">
      {props.items.map(([term, value]) => (
        <>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </>
      ))}
    </dl>
  );
}

export type BadgeTone = 'ok' | 'info' | 'error' | 'muted';

/** A short status word (`valid`, `revoked`); colour is never the only signal (the word is the content). */
export function Badge(props: { readonly tone: BadgeTone; readonly children?: Child }): JSX.Element {
  return <span class={`badge badge-${props.tone}`}>{props.children}</span>;
}

/** A point in time for people: UTC, minute precision, machine-readable in `datetime`. */
export function Time(props: { readonly at: number }): JSX.Element {
  const iso = new Date(props.at).toISOString();
  return <time datetime={iso}>{`${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`}</time>;
}
