// SPDX-License-Identifier: Apache-2.0
// What the panel's routes need from a renderer (ADR-0022). `packages/admin-ui` implements `AuthPages` with the real
// design; the host passes it as `AppDeps.pages`. Without one, the plain pages below are used: full HTML documents,
// every value escaped, no inline script or style, so they work under the panel's Content-Security-Policy.
// Pages only render: no storage, no fetch.

export type ProviderId = 'google' | 'github' | 'oidc' | 'cf-access';
export interface ProviderButton {
  readonly id: ProviderId;
  readonly label: string;
  /** `/auth/start/<id>` (with `?return=<path>` when the person was sent here from a page). */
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
  /** Placeholder home for /account and /admin until the screens exist; sign-out is a POST form to /auth/sign-out with `_csrf`. */
  home(p: { readonly user: PanelUser; readonly csrf: string; readonly area: 'account' | 'admin' }): string;
}

const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
/** Escapes text for an HTML text or attribute position. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

const NOTICES: Readonly<Record<SignInNotice, string>> = {
  refused: 'That sign-in was not accepted. Ask an administrator of this server if you should have access.',
  'signed-out': 'You have been signed out.',
  expired: 'Your session has ended. Sign in again to continue.',
  'none-configured': 'No sign-in is configured on this server.',
  reauth: 'Please confirm it is you: sign in again to continue.',
  'reauth-stale':
    'Cloudflare Access still holds your earlier login. Sign out of Cloudflare Access, then sign in again.',
  'reauth-old':
    'Your provider still reports your earlier sign-in. Sign out at the provider, then sign in again.',
  'try-again': 'That sign-in took too long or did not start on this page. Press the button again.',
  'all-ended': 'Every session on this server was ended. Sign in again.',
};

const signOutForm = (csrf: string): string => `<form method="post" action="/auth/sign-out">
<input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">
<button type="submit">Sign out</button>
</form>`;

function document(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="same-origin"><title>${escapeHtml(title)}</title></head><body>
<main>
${body}
</main></body></html>`;
}

/** The built-in renderer: unstyled, escaped, script-free. */
export const defaultPages: AuthPages = {
  signIn({ providers, notice, returnTo, accessLogoutHref }) {
    const note = notice === undefined ? '' : `<p role="status">${escapeHtml(NOTICES[notice])}</p>`;
    const list =
      providers.length === 0
        ? ''
        : `<ul>${providers
            .map((p) => `<li><a href="${escapeHtml(p.href)}">Sign in with ${escapeHtml(p.label)}</a></li>`)
            .join('')}</ul>`;
    void returnTo;
    const leave =
      accessLogoutHref === undefined
        ? ''
        : `<p><a href="${escapeHtml(accessLogoutHref)}">Sign out of Cloudflare Access</a></p>`;
    return document('Sign in', `<h1>Sign in</h1>${note}${list}${leave}`);
  },
  setup({ csrf, email, name, refused }) {
    const note =
      refused === true
        ? '<p role="alert">That setup code was not accepted. Run the setup command again for a new one.</p>'
        : '';
    return document(
      'Set up this server',
      `<h1>Set up this server</h1>
<p>You are signed in as ${escapeHtml(name)} (${escapeHtml(email)}). Paste the one-time setup code to become the owner.</p>${note}
<form method="post" action="/auth/setup">
<input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">
<label>Setup code <input name="code" type="password" autocomplete="off" required maxlength="200"></label>
<button type="submit">Become the owner</button>
</form>`,
    );
  },
  error({ status, title, message, user }) {
    const out = user?.csrf === undefined ? '' : signOutForm(user.csrf);
    return document(
      title,
      `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><p>(${status})</p>${out}`,
    );
  },
  home({ user, csrf, area }) {
    return document(
      area === 'admin' ? 'Administration' : 'Your account',
      `<h1>${area === 'admin' ? 'Administration' : 'Your account'}</h1>
<p>Signed in as ${escapeHtml(user.name)} (${escapeHtml(user.role)}).</p>
${signOutForm(csrf)}`,
    );
  },
};
