// SPDX-License-Identifier: Apache-2.0
/** @jsxImportSource hono/jsx */
// The pages of the sign-in routes (P4-02 mounts them). The interface is declared by the HTTP app
// (`packages/http-app/src/panel/pages.ts`); this package restates it structurally so it imports nothing from there.
import type { JSX } from 'hono/jsx/jsx-runtime';
import { Button, Form, Layout, PageHeader, TextField } from './components.tsx';
import { localHref } from './href.ts';

export type ProviderId = 'google' | 'github' | 'oidc' | 'cf-access';
export interface ProviderButton {
  readonly id: ProviderId;
  readonly label: string;
  /** `/auth/start/<id>` */
  readonly href: string;
}
export type SignInNotice =
  | 'refused'
  | 'signed-out'
  | 'expired'
  | 'none-configured'
  | 'reauth'
  | 'reauth-stale'
  | 'reauth-old'
  | 'try-again'
  | 'all-ended';
export interface PanelUser {
  readonly name: string;
  readonly role: 'owner' | 'admin' | 'member';
  /** With it, a page can offer sign-out. */
  readonly csrf?: string;
}
export interface AuthPages {
  signIn(p: {
    readonly providers: readonly ProviderButton[];
    readonly notice?: SignInNotice;
    readonly returnTo?: string;
    /** Re-authentication of a Cloudflare Access session: where to leave Access, so that it asks for a new login. */
    readonly accessLogoutHref?: string;
  }): string;
  /** POST /auth/setup with fields `_csrf` and `code`. */
  setup(p: {
    readonly csrf: string;
    readonly email: string;
    readonly name: string;
    readonly refused?: boolean;
  }): string;
  error(p: {
    readonly status: number;
    readonly title: string;
    readonly message: string;
    /** Signed-in person: the page offers sign-out. */
    readonly user?: PanelUser;
  }): string;
  /** Placeholder home for /account and /admin until the screens exist. */
  home(p: { readonly user: PanelUser; readonly csrf: string; readonly area: 'account' | 'admin' }): string;
}

/** Render a page synchronously, with the doctype. */
export function renderPage(node: JSX.Element): string {
  const out = (node as unknown as { toString(): string | Promise<string> }).toString();
  if (typeof out !== 'string') throw new TypeError('panel components must render synchronously');
  return `<!doctype html>${out}`;
}

/** Fixed text per notice. Nothing a request supplies is shown, and a refusal never says why. */
const NOTICES: Readonly<Record<SignInNotice, { readonly kind: 'info' | 'error'; readonly text: string }>> = {
  refused: {
    kind: 'error',
    text: 'Sign-in was not completed. If you expected access, ask an owner or admin of this server.',
  },
  'signed-out': { kind: 'info', text: 'You have been signed out.' },
  expired: { kind: 'info', text: 'Your session ended. Sign in again to continue.' },
  'none-configured': {
    kind: 'error',
    text: 'No sign-in method is configured on this server. Ask whoever runs it.',
  },
  reauth: { kind: 'info', text: 'Confirm it is you: sign in again to continue.' },
  'reauth-stale': {
    kind: 'error',
    text: 'Cloudflare Access still holds your earlier login. Sign out of Cloudflare Access, then sign in again.',
  },
  'reauth-old': {
    kind: 'error',
    text: 'Your provider still reports your earlier sign-in. Sign out at the provider, then sign in again.',
  },
  'try-again': {
    kind: 'error',
    text: 'That sign-in took too long or did not start on this page. Press the button again.',
  },
  'all-ended': { kind: 'info', text: 'Every session on this server was ended. Sign in again.' },
};

export function SignInPage(props: Parameters<AuthPages['signIn']>[0]): JSX.Element {
  // With nothing to sign in with, the only honest notice is that.
  const key: SignInNotice | undefined = props.providers.length === 0 ? 'none-configured' : props.notice;
  const notice = key === undefined ? undefined : NOTICES[key];
  // The server builds each provider href, return path included; it is only checked to be same-origin here.
  const withNext = (href: string): string => localHref(href);
  return (
    <Layout title="Sign in">
      <PageHeader title="Sign in" />
      {notice ? (
        <div class={`flash flash-${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
          {notice.text}
        </div>
      ) : null}
      {props.providers.length === 0 ? null : (
        <ul class="providers" aria-label="Sign-in methods">
          {props.providers.map((p) => (
            <li>
              <a class="button" href={withNext(p.href)}>
                {`Continue with ${p.label}`}
              </a>
            </li>
          ))}
        </ul>
      )}
      {props.accessLogoutHref === undefined ? null : (
        <p>
          Cloudflare Access can reuse an earlier login without asking. If it does not ask you to sign in,{' '}
          <a href={localHref(props.accessLogoutHref)}>sign out of Cloudflare Access</a> first. That ends your
          Access session for every application behind it.
        </p>
      )}
    </Layout>
  );
}

export function SetupPage(props: Parameters<AuthPages['setup']>[0]): JSX.Element {
  return (
    <Layout title="Set up the first owner">
      <PageHeader
        title="Set up the first owner"
        lead="This server has no owner yet. Enter the single-use setup code to become the owner."
      />
      <dl class="facts">
        <dt>Name</dt>
        <dd>{props.name}</dd>
        <dt>Email</dt>
        <dd>{props.email}</dd>
      </dl>
      {props.refused ? (
        <div class="flash flash-error" role="alert">
          That code was not accepted. Check it and try again.
        </div>
      ) : null}
      <Form action="/auth/setup" csrf={props.csrf} label="Owner setup">
        <TextField
          name="code"
          label="Setup code"
          type="password"
          required
          maxlength={200}
          hint="Printed once by the server command that created it."
        />
        <div class="actions">
          <Button>Become the owner</Button>
        </div>
      </Form>
    </Layout>
  );
}

/** The layout's person, when there is one to offer sign-out to. */
const signedIn = (user: PanelUser | undefined) =>
  user?.csrf === undefined ? undefined : { ...user, csrf: user.csrf };

export function ErrorPage(props: Parameters<AuthPages['error']>[0]): JSX.Element {
  return (
    <Layout title={props.title} user={signedIn(props.user)}>
      <PageHeader title={props.title} />
      <p>{props.message}</p>
      <p class="muted">
        <small>{`Error ${props.status}`}</small>
      </p>
      <p>
        <a href="/">Back to the start</a>
      </p>
    </Layout>
  );
}

export function HomePage(props: Parameters<AuthPages['home']>[0]): JSX.Element {
  const current = props.area === 'admin' ? '/admin' : '/account';
  return (
    <Layout
      title={props.area === 'admin' ? 'Administration' : 'Your account'}
      user={{ ...props.user, csrf: props.csrf }}
      current={current}
    >
      <PageHeader title={props.area === 'admin' ? 'Administration' : 'Your account'} />
      <p>{`Signed in as ${props.user.name}.`}</p>
      <p>The screens of this area are not built yet.</p>
    </Layout>
  );
}

/** The auth pages as full HTML documents, for the HTTP app to inject. */
export const authPages: AuthPages = {
  signIn: (p) => renderPage(<SignInPage {...p} />),
  setup: (p) => renderPage(<SetupPage {...p} />),
  error: (p) => renderPage(<ErrorPage {...p} />),
  home: (p) => renderPage(<HomePage {...p} />),
};
