// SPDX-License-Identifier: Apache-2.0
// Sign-in, first-owner setup, re-authentication and sign-out (ADR-0022). Every refusal of a sign-in is the same
// redirect to the same page: the browser never learns whether an identity was unknown, disabled, or not invited. What
// is refused is counted toward the per-address authentication-failure limit and leaves one throttled audit row.
import {
  createIdentityRuntime,
  csrfMatches,
  csrfTokenFor,
  hashToken,
  type IdentityProvider,
  type IdentityProviderId,
  type IdentityRuntime,
  isIdentityError,
  isRecentAuth,
  issueSession,
  loadSession,
  meetsAssurance,
  openState,
  type RedirectIdentityProvider,
  resolveSignIn,
  sealState,
  sessionAuthTime,
  timingSafeEqualHex,
  type VerifiedIdentity,
} from '@mirakl-bridge/auth';
import { type FetchLike, newRequestId } from '@mirakl-bridge/core';
import { StorageError } from '@mirakl-bridge/storage';
import type { Context, Hono } from 'hono';
import { recordAuthFailure, refuseBlockedAddress } from '../admin/api.ts';
import { BOOTSTRAP_CODE_PATTERN } from '../admin/bootstrap-link.ts';
import { ApiError, isStorageError } from '../admin/errors.ts';
import type { AppVariables } from '../mcp.ts';
import { clearCookie, htmlResponse, readCookie, redirectResponse, safeReturn, setCookie } from './http.ts';
import { type PanelKit, refusalOf } from './middleware.ts';
import type { PanelUser, ProviderButton, SignInNotice } from './pages.ts';

const SIGNIN_COOKIE = '__Host-mb_signin';
const SETUP_COOKIE = '__Host-mb_setup';
const INTENT_COOKIE = '__Host-mb_intent';
const INSECURE = (name: string): string => name.replace('__Host-', '');
const STATE_SECONDS = 600;
const NOTICES: readonly SignInNotice[] = [
  'refused',
  'signed-out',
  'expired',
  'reauth',
  'all-ended',
  'try-again',
];
const INTENT_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_FORM_BYTES = 4096;
/** The sign-out form may carry the authorize URL to return to (query up to 2048, form-encoded). */
const MAX_SIGN_OUT_BYTES = 8192;
/** Successful sign-ins per person: minting sessions in a loop is throttled whatever the provider. */
export const SIGNIN_LIMIT = 10;
export const SIGNIN_WINDOW_MS = 10 * 60_000;
/** A re-authentication through an OIDC provider must carry an `auth_time` no older than this. */
export const REAUTH_MAX_AGE_MS = 5 * 60_000;

/**
 * Whether a request to start a provider round trip came from this server's own page or from the person's own address
 * bar or bookmark (`Sec-Fetch-Site`, ADR-0039). A missing header is allowed: every current browser sends it over https
 * and another site cannot strip it, while refusing would trap an old browser on the sign-in page.
 */
const ownNavigation = (site: string | undefined): boolean =>
  site === undefined || site === 'same-origin' || site === 'none';

/** Clock skew allowed between the provider's `auth_time` and ours. */
const REAUTH_SKEW_MS = 60_000;

const b64 = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

async function challengeOf(verifier: string): Promise<string> {
  return b64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

export function registerAuthRoutes(
  app: Hono<{ Variables: AppVariables }>,
  kit: PanelKit,
  origin: string,
): void {
  const { deps } = kit;
  const secure = kit.secureCookies;
  const signinCookie = secure ? SIGNIN_COOKIE : INSECURE(SIGNIN_COOKIE);
  const setupCookie = secure ? SETUP_COOKIE : INSECURE(SETUP_COOKIE);
  const intentCookie = secure ? INTENT_COOKIE : INSECURE(INTENT_COOKIE);
  const config = deps.config.identity;
  const requireProof = config?.requireProvenReauth === true;
  const identityFetch: FetchLike = deps.identityFetch ?? ((url, init) => fetch(url, init));
  const runtime: IdentityRuntime | undefined =
    config === undefined || config.providers.length === 0
      ? undefined
      : createIdentityRuntime(config, {
          fetch: identityFetch,
          clock: deps.clock,
          testMode: deps.config.testMode,
          ...(deps.resolvesToPrivate === undefined ? {} : { resolvesToPrivate: deps.resolvesToPrivate }),
        });
  const providers: readonly IdentityProvider[] = runtime?.providers ?? [];
  const byId = (id: string): IdentityProvider | undefined => providers.find((p) => p.id === id);
  const cookieOpts = (maxAge: number) => ({ secure, maxAge });
  const redirectUri = (id: string): string => `${origin}/auth/callback/${id}`;

  const signInUrl = (notice?: SignInNotice, returnTo?: string): string => {
    const q = new URLSearchParams();
    if (notice !== undefined) q.set('notice', notice);
    if (returnTo !== undefined && returnTo !== '/account') q.set('return', returnTo);
    const s = q.toString();
    return `/auth/sign-in${s === '' ? '' : `?${s}`}`;
  };
  const refusedRedirect = (extra: string[] = []): Response => redirectResponse(signInUrl('refused'), extra);

  const buttons = (returnTo: string | undefined, reauth: boolean, intent?: string): ProviderButton[] =>
    providers.map((p) => {
      const q = new URLSearchParams();
      if (reauth) q.set('reauth', '1');
      if (returnTo !== undefined) q.set('return', returnTo);
      if (p.kind === 'header' && intent !== undefined) q.set('intent', intent);
      const s = q.toString();
      return { id: p.id, label: p.label, href: `/auth/start/${p.id}${s === '' ? '' : `?${s}`}` };
    });

  /**
   * The sign-in page. Cloudflare Access intercepts its button and comes back through the team's domain, so the browser
   * calls that request cross-site: the page gives the button a random value that its cookie also holds, which another
   * site can neither read nor set.
   */
  function signInPage(
    c: Context,
    o: {
      returnTo?: string | undefined;
      reauth?: boolean;
      notice?: SignInNotice | undefined;
      accessLogoutHref?: string | undefined;
    },
  ): Response {
    const cookies: string[] = [];
    let intent: string | undefined;
    if (providers.some((p) => p.kind === 'header')) {
      const held = readCookie(c.req.header('cookie'), intentCookie);
      intent = held !== undefined && INTENT_RE.test(held) ? held : b64(deps.random.bytes(32));
      cookies.push(setCookie(intentCookie, intent, cookieOpts(STATE_SECONDS)));
    }
    return htmlResponse(
      kit.pages.signIn({
        providers: buttons(o.returnTo, o.reauth === true, intent),
        ...(o.notice === undefined ? {} : { notice: o.notice }),
        ...(o.returnTo === undefined ? {} : { returnTo: o.returnTo }),
        ...(o.accessLogoutHref === undefined ? {} : { accessLogoutHref: o.accessLogoutHref }),
      }),
      200,
      cookies,
    );
  }

  /** Why this session cannot make a sensitive change here, and what to do instead (MB_REAUTH_REQUIRE_PROOF). */
  const unproven = (provider: IdentityProviderId, user: PanelUser): Response =>
    kit.errorPage(
      403,
      'Your provider cannot confirm a recent sign-in',
      `This server makes changes like this one only after a sign-in that the provider states is recent. ${
        provider === 'github' ? 'GitHub cannot state that.' : 'Your provider did not say when you signed in.'
      } ${
        provider === 'github' ? '' : 'Ask your administrator to have the provider send auth_time. '
      }Use a provider that does (an owner can unbind your identity, so that your next sign-in binds again), or make the change with the command line or the admin API.`,
      {},
      user,
    );

  /** Access gave no login time: signing out of Access and back in would only loop. */
  const noAccessTime = (user?: PanelUser): Response =>
    kit.errorPage(
      403,
      'Cloudflare Access did not report a login time',
      'This server cannot accept the sign-in as recent. Make the change with mirakl-bridge admin or the admin API, and ask your administrator to look at the server log ("access login time unavailable").',
      {},
      user,
    );

  /** The signed-in person of this request, for the pages that refuse a re-authentication. */
  async function viewer(c: Context, now: number): Promise<PanelUser | undefined> {
    const have = await loadSession(
      deps.storage,
      readCookie(c.req.header('cookie'), kit.sessionCookie),
      now,
      kit.limits,
    );
    return have.ok ? { name: have.user.name, role: have.user.role, csrf: have.csrf } : undefined;
  }

  /** The 429 page of a blocked address, or undefined. */
  async function blocked(address: string | undefined, now: number): Promise<Response | undefined> {
    try {
      await refuseBlockedAddress(deps, address, now);
      return undefined;
    } catch (e) {
      if (e instanceof ApiError)
        return kit.errorPage(
          429,
          'Too many attempts',
          'Too many failed attempts from this address. Try again in a minute.',
          {
            'retry-after': String(e.retryAfterSeconds ?? 60),
          },
        );
      throw e;
    }
  }

  const failedSignIn = (address: string | undefined, now: number, requestId: string): Promise<void> =>
    recordAuthFailure(deps, address, now, requestId, 'signin.refused');

  /** Ends the session of the cookie the browser sent, if it is a real one (a new sign-in never reuses it). */
  async function endOldSession(cookie: string | undefined, now: number): Promise<void> {
    if (cookie === undefined) return;
    const old = await loadSession(deps.storage, cookie, now, kit.limits);
    if (old.ok) await deps.storage.sessions.delete(old.session.id).catch(() => undefined);
  }

  /** Records the sign-in on the identity (last sign-in, current provider email); never blocks the sign-in. */
  async function touchSignIn(
    identityId: string,
    email: string,
    now: number,
    requestId: string,
  ): Promise<void> {
    try {
      await deps.storage.identities.touchSignIn(identityId, now, email);
    } catch (e) {
      deps.logger.warn('last sign-in could not be recorded', {
        requestId,
        error: e instanceof Error ? e.name : 'unknown',
      });
    }
  }

  /** Signs a verified identity in: policy, new session, cookies. */
  async function completeSignIn(
    who: VerifiedIdentity,
    o: {
      now: number;
      requestId: string;
      address: string | undefined;
      returnTo: string;
      oldCookie: string | undefined;
      clear: string[];
    },
  ): Promise<Response> {
    // Before the policy: a sign-in that is not strong enough binds and creates nothing.
    if (config !== undefined && !meetsAssurance(who, config)) {
      deps.logger.info('sign-in refused', {
        requestId: o.requestId,
        provider: who.provider,
        reason: 'assurance',
      });
      await failedSignIn(o.address, o.now, o.requestId);
      return refusedRedirect(o.clear);
    }
    const outcome = await resolveSignIn(
      deps.storage,
      who,
      { allowDomains: config?.allowDomains ?? [] },
      { now: o.now, requestId: o.requestId },
    );
    if (outcome.kind === 'refused') {
      deps.logger.info('sign-in refused', {
        requestId: o.requestId,
        provider: who.provider,
        reason: outcome.reason,
      });
      await failedSignIn(o.address, o.now, o.requestId);
      return refusedRedirect(o.clear);
    }
    if (outcome.kind === 'setup') {
      const secret = b64(deps.random.bytes(32));
      const sealed = await sealState(
        deps.keyring,
        'setup',
        {
          provider: who.provider,
          subject: who.subject,
          email: who.email,
          name: who.displayName ?? '',
          csrf: secret,
          authAt: sessionAuthTime(who, requireProof, o.now),
        },
        o.now,
      );
      return redirectResponse('/auth/setup', [
        ...o.clear,
        setCookie(setupCookie, sealed, cookieOpts(STATE_SECONDS)),
      ]);
    }
    const throttle = await deps.storage.limits.hit(
      `sgn:${outcome.user.id}`,
      SIGNIN_LIMIT,
      SIGNIN_WINDOW_MS,
      o.now,
    );
    if (!throttle.allowed) {
      deps.logger.info('sign-in refused', {
        requestId: o.requestId,
        provider: who.provider,
        reason: 'throttled',
      });
      await failedSignIn(o.address, o.now, o.requestId);
      return refusedRedirect(o.clear);
    }
    const issued = await issueSession(deps.storage, {
      user: outcome.user,
      identity: outcome.identity,
      authenticatedAt: sessionAuthTime(who, requireProof, o.now),
      now: o.now,
      limits: kit.limits,
      random: deps.random,
      audit: {
        at: o.now,
        kind: 'auth',
        action: 'signin.ok',
        outcome: 'ok',
        userId: outcome.user.id,
        requestId: o.requestId,
      },
    });
    if (issued === undefined) {
      await failedSignIn(o.address, o.now, o.requestId);
      return refusedRedirect(o.clear);
    }
    await touchSignIn(outcome.identity.id, who.email, o.now, o.requestId);
    await endOldSession(o.oldCookie, o.now);
    return redirectResponse(o.returnTo, [
      ...o.clear,
      setCookie(kit.sessionCookie, issued.cookieValue, cookieOpts((kit.limits.maxMs / 1000) | 0)),
    ]);
  }

  async function safely(
    c: Context,
    fn: (requestId: string, now: number, address: string | undefined) => Promise<Response>,
  ): Promise<Response> {
    const requestId = newRequestId(deps.random);
    const now = deps.clock.now();
    const address = deps.clientAddress?.(c.req.raw, c.env);
    try {
      return await fn(requestId, now, address);
    } catch (error) {
      deps.logger.error('panel request failed', {
        requestId,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return kit.errorPage(
        500,
        'Something went wrong',
        `The server could not complete the request. Reference: ${requestId}.`,
      );
    }
  }

  app.get('/', () => redirectResponse('/account', [], 302));

  app.get('/auth/sign-in', (c) =>
    safely(c, async (_id, now) => {
      const query = new URL(c.req.url).searchParams;
      const returnTo = safeReturn(query.get('return'));
      const asked = query.get('notice');
      let notice = NOTICES.find((n) => n === asked);
      // Someone who is signed in already goes on, unless they were sent here to sign in again.
      if (notice !== 'reauth') {
        const have = await loadSession(
          deps.storage,
          readCookie(c.req.header('cookie'), kit.sessionCookie),
          now,
          kit.limits,
        );
        if (have.ok) return redirectResponse(returnTo);
      }
      if (providers.length === 0) notice = 'none-configured';
      return signInPage(c, { notice, ...(query.has('return') ? { returnTo } : {}) });
    }),
  );

  app.get('/auth/reauth', (c) =>
    safely(c, async (_id, now) => {
      const query = new URL(c.req.url).searchParams;
      const returnTo = safeReturn(query.get('return'));
      const have = await loadSession(
        deps.storage,
        readCookie(c.req.header('cookie'), kit.sessionCookie),
        now,
        kit.limits,
      );
      if (!have.ok) return redirectResponse(signInUrl(undefined, returnTo));
      if (isRecentAuth(have.session.authenticatedAt, now)) return redirectResponse(returnTo);
      const { session, user } = have;
      // No round trip through GitHub can ever help.
      if (requireProof && session.provider === 'github')
        return unproven('github', { name: user.name, role: user.role, csrf: have.csrf });
      // Access reuses its session without asking anything: the way to a new login is to leave Access first. Its logout
      // is served by Cloudflare on this host and sends the person back to this page, where nothing redirects by itself.
      const stale = query.get('stale') === '1';
      // A session without a login time (0) came from an Access that did not report one: a logout would not change that.
      const accessLogoutHref =
        session.provider === 'cf-access' && (stale || session.authenticatedAt > 0)
          ? `/cdn-cgi/access/logout?returnTo=${encodeURIComponent(
              `${origin}/auth/reauth?return=${encodeURIComponent(returnTo)}`,
            )}`
          : undefined;
      return signInPage(c, {
        returnTo,
        reauth: true,
        notice:
          query.get('expired') === '1'
            ? 'try-again'
            : stale
              ? session.provider === 'cf-access'
                ? 'reauth-stale'
                : 'reauth-old'
              : 'reauth',
        accessLogoutHref,
      });
    }),
  );

  app.get('/auth/start/:provider', (c) =>
    safely(c, async (requestId, now, address) => {
      const provider = byId(c.req.param('provider'));
      if (provider === undefined)
        return kit.errorPage(404, 'Not found', 'There is no such sign-in method on this server.');
      const hold = await blocked(address, now);
      if (hold !== undefined) return hold;
      const query = new URL(c.req.url).searchParams;
      const returnTo = safeReturn(query.get('return'));
      const reauth = query.get('reauth') === '1';
      // Another site cannot start a sign-in for the person (ADR-0039): it gets the page with the buttons.
      const intent = query.get('intent');
      const fromOurPage =
        provider.kind === 'header' &&
        intent !== null &&
        INTENT_RE.test(intent) &&
        readCookie(c.req.header('cookie'), intentCookie) === intent;
      if (!ownNavigation(c.req.header('sec-fetch-site')) && !fromOurPage) {
        const back = returnTo === '/account' ? '' : `return=${encodeURIComponent(returnTo)}`;
        const to = reauth ? '/auth/reauth' : '/auth/sign-in';
        // With a value that no longer matches, the person did press our button: the cookie ran out meanwhile.
        const why =
          provider.kind === 'header' && intent !== null ? (reauth ? 'expired=1' : 'notice=try-again') : '';
        const extra = [back, why].filter((v) => v !== '').join('&');
        return redirectResponse(extra === '' ? to : `${to}?${extra}`);
      }
      const oldCookie = readCookie(c.req.header('cookie'), kit.sessionCookie);
      if (provider.kind === 'header') {
        let who: VerifiedIdentity;
        try {
          who = await provider.verify(c.req.raw.headers);
        } catch (e) {
          deps.logger.info('sign-in refused', {
            requestId,
            provider: provider.id,
            code: isIdentityError(e) ? e.code : 'error',
          });
          await failedSignIn(address, now, requestId);
          return refusedRedirect();
        }
        if (who.authTimeFailure !== undefined)
          deps.logger.warn('access login time unavailable', { requestId, reason: who.authTimeFailure });
        // Access has no redirect flow to force a prompt: a re-authentication needs an Access login made just now,
        // however valid the assertion is (ADR-0039).
        const at = who.authenticatedAt;
        if (reauth && (at === undefined || now - at > REAUTH_MAX_AGE_MS)) {
          deps.logger.info('re-authentication refused', {
            requestId,
            provider: provider.id,
            code: at === undefined ? 'reauth_missing_auth_time' : 'reauth_stale',
          });
          if (at === undefined) return noAccessTime(await viewer(c, now));
          return redirectResponse(`/auth/reauth?return=${encodeURIComponent(returnTo)}&stale=1`);
        }
        return completeSignIn(who, { now, requestId, address, returnTo, oldCookie, clear: [] });
      }
      const state = b64(deps.random.bytes(32));
      const nonce = b64(deps.random.bytes(32));
      const verifier = b64(deps.random.bytes(32));
      let url: URL;
      try {
        url = await provider.authorizationUrl({
          redirectUri: redirectUri(provider.id),
          state,
          nonce,
          codeChallenge: await challengeOf(verifier),
          ...(reauth ? { reauth: true } : {}),
        });
      } catch (e) {
        deps.logger.warn('sign-in could not start', {
          requestId,
          provider: provider.id,
          code: isIdentityError(e) ? e.code : 'error',
        });
        return kit.errorPage(
          503,
          'Sign-in unavailable',
          'The sign-in service could not be reached. Try again in a minute.',
        );
      }
      const sealed = await sealState(
        deps.keyring,
        'signin',
        { provider: provider.id, state, nonce, verifier, returnTo, reauth },
        now,
      );
      return redirectResponse(url.href, [setCookie(signinCookie, sealed, cookieOpts(STATE_SECONDS))], 302);
    }),
  );

  app.get('/auth/callback/:provider', (c) =>
    safely(c, async (requestId, now, address) => {
      const clear = [clearCookie(signinCookie, secure)];
      const provider = byId(c.req.param('provider'));
      if (provider === undefined || provider.kind !== 'redirect')
        return kit.errorPage(404, 'Not found', 'There is no such sign-in method on this server.');
      const hold = await blocked(address, now);
      if (hold !== undefined) return hold;
      const query = new URL(c.req.url).searchParams;
      const state = await openState(
        deps.keyring,
        'signin',
        readCookie(c.req.header('cookie'), signinCookie),
        now,
      );
      const code = query.get('code');
      const given = query.get('state');
      const returnTo = safeReturn(str(state?.['returnTo']));
      if (
        state === undefined ||
        state['provider'] !== provider.id ||
        typeof state['state'] !== 'string' ||
        given === null ||
        given.length !== state['state'].length ||
        !timingSafeEqualHex(await hashToken(given), await hashToken(state['state'])) ||
        query.has('error') ||
        code === null ||
        code.length === 0 ||
        code.length > 2048
      ) {
        deps.logger.info('sign-in refused', {
          requestId,
          provider: provider.id,
          code: state === undefined ? 'unknown_state' : 'invalid_callback',
        });
        await failedSignIn(address, now, requestId);
        return refusedRedirect(clear);
      }
      let who: VerifiedIdentity;
      try {
        const issuer = query.get('iss');
        who = await (provider as RedirectIdentityProvider).complete({
          code,
          redirectUri: redirectUri(provider.id),
          codeVerifier: str(state['verifier']) ?? '',
          nonce: str(state['nonce']) ?? '',
          ...(issuer === null ? {} : { issuer }),
        });
      } catch (e) {
        deps.logger.info('sign-in refused', {
          requestId,
          provider: provider.id,
          code: isIdentityError(e) ? e.code : 'error',
        });
        await failedSignIn(address, now, requestId);
        return refusedRedirect(clear);
      }
      const reauth = state['reauth'] === true;
      // A re-authentication through OIDC must prove the person signed in again just now: `max_age=0` obliges the
      // provider to say when (`auth_time`). A provider that sends none, or an old one, did not re-authenticate; the
      // session stays as it was and the person is asked again. (GitHub cannot be forced to prompt: its round trip is
      // kept and the limit is documented.)
      // Google sends `auth_time` only when the project enabled it: without one, Google's round trip is kept (like
      // GitHub's; documented), and a stale one is refused. Generic OIDC must send it (OIDC Core, `max_age`).
      if (reauth && (provider.id === 'oidc' || provider.id === 'google')) {
        const at = who.authenticatedAt;
        const missingAllowed = provider.id === 'google' && !requireProof;
        const code =
          at === undefined
            ? missingAllowed
              ? undefined
              : 'reauth_missing_auth_time'
            : now - at > REAUTH_MAX_AGE_MS || at - now > REAUTH_SKEW_MS
              ? 'reauth_stale'
              : undefined;
        if (code !== undefined) {
          deps.logger.info('re-authentication refused', { requestId, provider: provider.id, code });
          // Asking the same provider again would not help: it did not say when, so say what does.
          if (at === undefined) {
            const user = await viewer(c, now);
            if (user !== undefined) {
              const page = unproven(provider.id, user);
              for (const x of clear) page.headers.append('set-cookie', x);
              return page;
            }
          }
          const back = returnTo === '/account' ? '' : `return=${encodeURIComponent(returnTo)}`;
          const extra = [back, at === undefined ? '' : 'stale=1'].filter((v) => v !== '').join('&');
          return redirectResponse(extra === '' ? '/auth/reauth' : `/auth/reauth?${extra}`, clear);
        }
      }
      return completeSignIn(who, {
        now,
        requestId,
        address,
        returnTo,
        oldCookie: readCookie(c.req.header('cookie'), kit.sessionCookie),
        clear,
      });
    }),
  );

  type Pending = {
    provider: IdentityProviderId;
    subject: string;
    email: string;
    name: string;
    csrf: string;
    authAt: number;
  };
  const pendingOf = async (cookie: string | undefined, now: number): Promise<Pending | undefined> => {
    const s = await openState(deps.keyring, 'setup', cookie, now);
    if (s === undefined) return undefined;
    const { provider, subject, email, name, csrf, authAt } = s;
    if (
      (provider !== 'google' && provider !== 'github' && provider !== 'oidc' && provider !== 'cf-access') ||
      typeof subject !== 'string' ||
      typeof email !== 'string' ||
      typeof name !== 'string' ||
      typeof csrf !== 'string' ||
      typeof authAt !== 'number'
    )
      return undefined;
    return { provider, subject, email, name, csrf, authAt };
  };

  app.get('/auth/setup', (c) =>
    safely(c, async (_id, now) => {
      const pending = await pendingOf(readCookie(c.req.header('cookie'), setupCookie), now);
      if (pending === undefined || (await deps.storage.users.count('owner')) > 0)
        return redirectResponse(signInUrl(), pending === undefined ? [] : [clearCookie(setupCookie, secure)]);
      return htmlResponse(
        kit.pages.setup({
          csrf: await csrfTokenFor(pending.csrf),
          email: pending.email,
          name: pending.name === '' ? pending.email : pending.name,
        }),
      );
    }),
  );

  app.post('/auth/setup', (c) =>
    safely(c, async (requestId, now, address) => {
      const hold = await blocked(address, now);
      if (hold !== undefined) return hold;
      const cookie = readCookie(c.req.header('cookie'), setupCookie);
      const pending = await pendingOf(cookie, now);
      if (pending === undefined) return redirectResponse(signInUrl());
      const type = c.req.header('content-type') ?? '';
      let form: Record<string, unknown> = {};
      if (/^application\/x-www-form-urlencoded/i.test(type)) {
        const text = await c.req.text();
        if (text.length > MAX_FORM_BYTES)
          return kit.errorPage(413, 'Too large', 'The request is larger than this server accepts.');
        form = Object.fromEntries(new URLSearchParams(text));
      }
      const csrf = str(form['_csrf']);
      if (!(await csrfMatches(pending.csrf, csrf))) {
        kit.security.anonymous('setup-csrf', 'first-owner setup refused: missing or wrong CSRF token');
        return kit.errorPage(
          403,
          'Request refused',
          'This form is no longer valid. Go back, reload the page and try again.',
        );
      }
      const code = str(form['code'])?.trim() ?? '';
      const page = (refused: boolean): Response =>
        htmlResponse(
          kit.pages.setup({
            csrf: csrf as string,
            email: pending.email,
            name: pending.name === '' ? pending.email : pending.name,
            ...(refused ? { refused: true } : {}),
          }),
          refused ? 401 : 200,
        );
      if (!BOOTSTRAP_CODE_PATTERN.test(code)) {
        await recordAuthFailure(deps, address, now, requestId, 'setup.refused');
        return page(true);
      }
      let claimed: Awaited<ReturnType<typeof deps.storage.bootstrap.claimWithIdentity>>;
      try {
        claimed = await deps.storage.bootstrap.claimWithIdentity(
          {
            hash: await hashToken(code),
            name: pending.name === '' ? (pending.email.split('@')[0] ?? 'Owner') : pending.name.slice(0, 100),
            email: pending.email,
            provider: pending.provider,
            subject: pending.subject,
            requestId,
          },
          now,
        );
      } catch (e) {
        if (!(e instanceof StorageError) && !isStorageError(e)) throw e;
        claimed = undefined; // the email or identity is taken: nothing was written and the code is still usable
      }
      if (claimed === undefined) {
        await recordAuthFailure(deps, address, now, requestId, 'setup.refused');
        return page(true);
      }
      deps.logger.info('first owner created through sign-in', { requestId });
      const issued = await issueSession(deps.storage, {
        user: claimed.user,
        identity: claimed.identity,
        authenticatedAt: pending.authAt,
        now,
        limits: kit.limits,
        random: deps.random,
        audit: {
          at: now,
          kind: 'auth',
          action: 'signin.ok',
          outcome: 'ok',
          userId: claimed.user.id,
          requestId,
        },
      });
      const clear = [clearCookie(setupCookie, secure)];
      if (issued === undefined) return redirectResponse(signInUrl('refused'), clear);
      await touchSignIn(claimed.identity.id, pending.email, now, requestId);
      await endOldSession(readCookie(c.req.header('cookie'), kit.sessionCookie), now);
      return redirectResponse('/admin', [
        ...clear,
        setCookie(kit.sessionCookie, issued.cookieValue, cookieOpts((kit.limits.maxMs / 1000) | 0)),
      ]);
    }),
  );

  app.post('/auth/sign-out', (c) =>
    safely(c, async (requestId, now) => {
      const cookie = readCookie(c.req.header('cookie'), kit.sessionCookie);
      const found = await loadSession(deps.storage, cookie, now, kit.limits);
      const clear = [clearCookie(kit.sessionCookie, secure)];
      if (!found.ok) return redirectResponse(signInUrl(), clear);
      let presented = c.req.header('x-csrf-token');
      let back = '';
      if (/^application\/x-www-form-urlencoded/i.test(c.req.header('content-type') ?? '')) {
        const text = await c.req.text();
        if (text.length <= MAX_SIGN_OUT_BYTES) {
          const form = new URLSearchParams(text);
          presented ??= form.get('_csrf') ?? undefined;
          // Sent by the consent page: where the next person to sign in goes back to.
          back = safeReturn(form.get('return'), '');
        }
      }
      if (!(await csrfMatches(found.secret, presented))) {
        await kit.security.refused(
          refusalOf(deps, 'csrf.refused', found.user.id),
          'sign-out refused: missing or wrong CSRF token',
        );
        return kit.errorPage(
          403,
          'Request refused',
          'This form is no longer valid. Go back, reload the page and try again.',
        );
      }
      await deps.storage.sessions.delete(found.session.id, {
        audit: { at: now, kind: 'auth', action: 'signout', outcome: 'ok', userId: found.user.id, requestId },
      });
      return redirectResponse(signInUrl('signed-out', back === '' ? undefined : back), clear);
    }),
  );
}
