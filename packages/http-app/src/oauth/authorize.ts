// SPDX-License-Identifier: Apache-2.0
// `GET` and `POST /oauth/authorize` (ADR-0023): the one place a person signed in to the panel decides whether a client
// may open a workspace. Every failure before the client and its redirect URI are trusted is a page, never a redirect.
// After that, a refusal the person did not choose (no grant, a malformed request, a client the server does not take) is
// an error page with a "Return to <app>" link carrying `error`, `state` and `iss`: leaving needs a click, so the server
// is never a redirector for a client's registered address. Only the person's own Deny or Approve redirect on their own.

import {
  type ConsentPageProps,
  consentPage,
  DECISION_FIELD,
  type OAuthPageError,
  type OAuthReturnLink,
  oauthErrorPage,
  REQUEST_FIELD,
  WRITES_FIELD,
} from '@mirakl-bridge/admin-ui';
import {
  cimdHost,
  csrfMatches,
  effectiveGroups,
  hashToken,
  isDcrClientId,
  loadSession,
  MAX_LIVE_DEVICE_TOKENS_PER_USER,
  newDeviceHash,
  newOAuthSecret,
  OAUTH_CODE_TTL_MS,
  OAUTH_DEVICE_TTL_MS,
  OAUTH_REQUEST_TTL_MS,
  openAuthorizationRequest,
  parseAuthorizationRequest,
  type RedirectErrorCode,
  redirectTarget,
  redirectUriMatches,
  sanitizeClientName,
  sealAuthorizationRequest,
  slugFromResource,
} from '@mirakl-bridge/auth';
import { newRequestId } from '@mirakl-bridge/core';
import { type OAuthClientRecord, StorageError, type UserRecord } from '@mirakl-bridge/storage';
import { appendAudit } from '../audit.ts';
import { deploymentWrites } from '../deps.ts';
import {
  htmlResponse,
  PANEL_CSP,
  readCookie,
  redirectResponse,
  safeReturn,
  withPanelHeaders,
} from '../panel/http.ts';
import { refusalOf } from '../panel/middleware.ts';
import type { OAuthApp, OAuthCtx, OAuthKit } from './context.ts';
import { isFormType, readCappedText, withQuery } from './http.ts';
import { bucketOf, hit, OAUTH_LIMITS, recordRefusal, WINDOWS } from './limits.ts';
import { dcrEnabled, OAuthAudit } from './settings.ts';

const MAX_FORM_BYTES = 8192;

const PAGE_STATUS: Readonly<Record<OAuthPageError, number>> = {
  invalid_request: 400,
  invalid_client: 400,
  invalid_redirect_uri: 400,
  client_disabled: 403,
  dcr_disabled: 403,
  request_expired: 400,
  device_cap: 409,
  oauth_disabled: 404,
  rate_limited: 429,
  access_denied: 403,
};

interface LiveSession {
  readonly sessionId: string;
  readonly csrfSecret: string;
  readonly csrf: string;
  readonly user: UserRecord;
}

/** The sealed fields of an authorization request that passed every check of the GET. */
interface SealedRequest {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state?: string;
  readonly codeChallenge: string;
  readonly resource: string;
  /** The client asked for `mirakl:write` and every switch allowed it when the page was made (re-checked on POST). */
  readonly write?: boolean;
  /** Random per form: the form is single-use. */
  readonly nonce: string;
}

/** `form-action` of the consent page must allow the redirect that answers the POST (browsers apply it to redirects). */
function formActionSource(uri: string): string {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(uri)?.[1]?.toLowerCase() ?? '';
  try {
    if (scheme === 'https') return new URL(uri).origin;
    if (scheme === 'http') return `http://${new URL(uri).hostname}:*`;
  } catch {
    // fall through: nothing more than the scheme
  }
  return `${scheme}:`;
}

export function mountAuthorize(app: OAuthApp, kit: OAuthKit): void {
  const { deps } = kit;
  const { storage, logger } = deps;

  /** The person of a session, so an error page shown to them offers sign-out. */
  const who = (session: LiveSession | undefined) =>
    session === undefined
      ? {}
      : { user: { name: session.user.name, role: session.user.role, csrf: session.csrf } };

  const page = (
    code: OAuthPageError,
    extra: Record<string, string> = {},
    session?: LiveSession,
  ): Response => {
    const res = htmlResponse(oauthErrorPage({ code, ...who(session) }), PAGE_STATUS[code]);
    for (const [k, v] of Object.entries(extra)) res.headers.set(k, v);
    return withPanelHeaders(res);
  };

  const redirectToClient = (
    redirectUri: string,
    params: { code?: string; error?: string; description?: string; state?: string | undefined },
  ): Response =>
    withPanelHeaders(
      redirectResponse(
        withQuery(redirectUri, {
          ...(params.code === undefined ? {} : { code: params.code }),
          ...(params.error === undefined ? {} : { error: params.error }),
          ...(params.description === undefined ? {} : { error_description: params.description }),
          state: params.state,
          iss: kit.origin,
        }),
      ),
    );

  /** An error page with a link back to the app; nothing leaves this server until the person clicks it. */
  const refusedPage = (
    code: OAuthPageError,
    redirectUri: string,
    error: RedirectErrorCode | 'access_denied' | 'unauthorized_client',
    description: string,
    state: string | undefined,
    session: LiveSession,
  ): Response => {
    const returnTo: OAuthReturnLink = {
      href: withQuery(redirectUri, { error, error_description: description, state, iss: kit.origin }),
      label: redirectTarget(redirectUri).label,
    };
    return withPanelHeaders(
      htmlResponse(oauthErrorPage({ code, returnTo, ...who(session) }), PAGE_STATUS[code]),
    );
  };

  const refusedRedirect = (
    redirectUri: string,
    error: RedirectErrorCode | 'access_denied' | 'unauthorized_client',
    description: string,
    state: string | undefined,
  ): Response => redirectToClient(redirectUri, { error, description, state });

  async function safely(fn: (requestId: string, now: number) => Promise<Response>) {
    const requestId = newRequestId(deps.random);
    try {
      return await fn(requestId, deps.clock.now());
    } catch (error) {
      logger.error('oauth authorize failed', {
        requestId,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return withPanelHeaders(
        kit.panel.errorPage(
          500,
          'Something went wrong',
          `The server could not complete the request. Reference: ${requestId}.`,
        ),
      );
    }
  }

  async function liveSession(c: OAuthCtx, now: number): Promise<LiveSession | undefined> {
    const cookie = readCookie(c.req.header('cookie'), kit.panel.sessionCookie);
    const found = await loadSession(storage, cookie, now, kit.panel.limits);
    if (!found.ok) return undefined;
    return { sessionId: found.session.id, csrfSecret: found.secret, csrf: found.csrf, user: found.user };
  }

  /** A 429 page when this address, or this session, is over its authorization limit. */
  async function throttled(
    ns: 'oa-az-addr' | 'oa-az-ses',
    value: string,
    bucket: string | undefined,
    requestId: string,
    now: number,
    session?: LiveSession,
  ): Promise<Response | undefined> {
    const h = await hit(deps, ns, value, OAUTH_LIMITS.authorizePerMinute, WINDOWS.minute, now);
    if (h.allowed) return undefined;
    await recordRefusal(deps, 'rate_limited_authorize', bucket, now, requestId);
    return page('rate_limited', { 'retry-after': String(h.retryAfterSeconds) }, session);
  }

  /** The client of a request: a stored DCR row, or a CIMD row reused until stale and fetched again after. */
  async function resolveClient(
    clientId: string,
    now: number,
    requestId: string,
    bucket: string | undefined,
    session: LiveSession,
  ): Promise<{ readonly client: OAuthClientRecord } | { readonly refusal: Response }> {
    let row = await storage.oauth.clients.byClientId(clientId);
    if (row?.disabledAt !== undefined) return { refusal: page('client_disabled', {}, session) };
    if (isDcrClientId(clientId))
      return row === undefined ? { refusal: page('invalid_client', {}, session) } : { client: row };
    if (row?.staleAt !== undefined && now < row.staleAt) return { client: row };
    const host = cimdHost(clientId);
    if (host === undefined) return { refusal: page('invalid_client', {}, session) };
    if (row === undefined) {
      // A client id not stored yet: one member cannot grow the table, or burn a host's shared budget, quickly.
      const fresh = await hit(
        deps,
        'oa-cimd-new',
        session.sessionId,
        OAUTH_LIMITS.cimdNewPerSessionPer10Minutes,
        WINDOWS.tenMinutes,
        now,
      );
      if (!fresh.allowed) {
        await recordRefusal(deps, 'rate_limited_cimd_session', bucket, now, requestId);
        return { refusal: page('rate_limited', { 'retry-after': String(fresh.retryAfterSeconds) }, session) };
      }
    }
    const h = await hit(
      deps,
      'oa-cimd',
      host.toLowerCase(),
      OAUTH_LIMITS.cimdPerHostPerMinute,
      WINDOWS.minute,
      now,
    );
    if (!h.allowed) {
      await recordRefusal(deps, 'rate_limited_cimd', bucket, now, requestId);
      return { refusal: page('rate_limited', { 'retry-after': String(h.retryAfterSeconds) }, session) };
    }
    const fetched = await kit.metadataFetch.fetchDocument(clientId, now);
    if (!fetched.ok) {
      // The code only: neither the URL's query nor the response text may reach a log.
      logger.info('client metadata refused', { requestId, reason: fetched.code });
      return { refusal: page('invalid_client', {}, session) };
    }
    row = await storage.oauth.clients.upsertCimd(
      {
        clientId,
        ...(fetched.value.name === undefined ? {} : { name: fetched.value.name }),
        redirectUris: fetched.value.redirectUris,
        authMethod: 'none',
        fetchedAt: fetched.fetchedAt,
        staleAt: fetched.staleAt,
      },
      now,
    );
    if (row.disabledAt !== undefined) return { refusal: page('client_disabled', {}, session) };
    return { client: row };
  }

  /** Every write switch but the token's is on (ADR-0024): the box may be offered, and ticking it may count. */
  const writesAllowed = (
    workspace: { readonly writes: boolean; readonly writesExperimental: boolean },
    grant: { readonly writes: boolean },
  ): boolean =>
    deploymentWrites(deps.config) && workspace.writes && workspace.writesExperimental && grant.writes;

  /** The person's grant on the workspace of `slug`, with the workspace; undefined when they have none. */
  async function grantOn(userId: string, slug: string) {
    const workspace = await storage.workspaces.bySlug(slug);
    if (workspace === undefined) return undefined;
    const grants = await storage.grants.list({ workspaceId: workspace.id, userId, limit: 1 });
    const grant = grants.items[0];
    return grant === undefined ? undefined : { workspace, grant };
  }

  // ---- GET ----------------------------------------------------------------------------------------------------------

  app.get('/oauth/authorize', (c) =>
    safely(async (requestId, now) => {
      const url = new URL(c.req.url);
      const bucket = bucketOf(deps, c.req.raw, c.env);
      const early = await throttled('oa-az-addr', bucket ?? 'none', bucket, requestId, now);
      if (early !== undefined) return early;

      // 1. Syntax: no fetch, no storage.
      const parsed = parseAuthorizationRequest(url.searchParams, {
        origin: kit.origin,
        testMode: deps.config.testMode,
      });
      if (!parsed.ok && parsed.stage === 'page')
        return page(
          parsed.reason === 'invalid_redirect_uri'
            ? 'invalid_redirect_uri'
            : parsed.reason === 'invalid_client_id'
              ? 'invalid_client'
              : 'invalid_request',
        );

      // 2. Without a session: sign in first, then come back to this very URL. Nothing is fetched for a stranger.
      const session = await liveSession(c, now);
      if (session === undefined) {
        const back = safeReturn(`${url.pathname}${url.search}`, '');
        if (back === '') return page('invalid_request');
        return withPanelHeaders(redirectResponse(`/auth/sign-in?return=${encodeURIComponent(back)}`));
      }
      const limited = await throttled('oa-az-ses', session.sessionId, bucket, requestId, now, session);
      if (limited !== undefined) return limited;

      // 3. The client and its redirect URI. Pages only.
      const clientId = parsed.ok ? parsed.value.clientId : parsed.clientId;
      const redirectUri = parsed.ok ? parsed.value.redirectUri : parsed.redirectUri;
      const resolved = await resolveClient(clientId, now, requestId, bucket, session);
      if ('refusal' in resolved) return resolved.refusal;
      const client = resolved.client;
      if (!redirectUriMatches(client.redirectUris, redirectUri))
        return page('invalid_redirect_uri', {}, session);

      // 4. From here a refusal is a page that offers a way back to the client (never an automatic redirect).
      if (!parsed.ok)
        return refusedPage(
          'invalid_request',
          redirectUri,
          parsed.error,
          parsed.errorDescription,
          parsed.state,
          session,
        );
      const req = parsed.value;
      if (client.kind === 'dcr' && !(await dcrEnabled(storage)))
        return refusedPage(
          'dcr_disabled',
          redirectUri,
          'unauthorized_client',
          'This server does not accept this kind of client right now.',
          req.state,
          session,
        );
      const access = await grantOn(session.user.id, req.slug);
      if (access === undefined)
        return refusedPage(
          'access_denied',
          redirectUri,
          'access_denied',
          'You do not have access to this workspace.',
          req.state,
          session,
        );
      const { workspace, grant } = access;

      const sealedRequest: SealedRequest = {
        clientId,
        redirectUri,
        ...(req.state === undefined ? {} : { state: req.state }),
        codeChallenge: req.codeChallenge,
        resource: req.resource,
        ...(req.wantsWrite && writesAllowed(workspace, grant) ? { write: true } : {}),
        nonce: newRequestId(deps.random) + newRequestId(deps.random),
      };
      const sealed = await sealAuthorizationRequest(
        deps.keyring,
        { ...sealedRequest },
        session.sessionId,
        now,
      );
      const here = safeReturn(`${url.pathname}${url.search}`, '');
      const props: ConsentPageProps = {
        days: OAUTH_DEVICE_TTL_MS / (24 * 60 * 60_000),
        client: {
          ...(client.name === undefined ? {} : { name: client.name }),
          verified:
            client.kind === 'cimd' ? { kind: 'cimd', host: cimdHost(clientId) ?? '' } : { kind: 'dcr' },
        },
        returnTo: redirectTarget(redirectUri),
        workspace: { name: workspace.name, slug: workspace.slug, role: workspace.role },
        groups: effectiveGroups(workspace.groups, grant.groups, workspace.accounting && grant.accounting),
        customerData: workspace.customerData && grant.customerData,
        accounting: workspace.accounting && grant.accounting,
        shopsNarrowed: grant.shopIds !== undefined,
        person: { name: session.user.name, email: session.user.email },
        role: session.user.role,
        ...(here === '' ? {} : { signOutReturn: here }),
        ...(sealedRequest.write === true ? { offerWrites: true } : {}),
        form: { action: '/oauth/authorize', csrf: session.csrf, request: sealed },
      };
      const res = withPanelHeaders(htmlResponse(consentPage(props)));
      res.headers.set(
        'content-security-policy',
        PANEL_CSP.replace("form-action 'self'", `form-action 'self' ${formActionSource(redirectUri)}`),
      );
      return res;
    }),
  );

  // ---- POST ---------------------------------------------------------------------------------------------------------

  app.post('/oauth/authorize', (c) =>
    safely(async (requestId, now) => {
      const bucket = bucketOf(deps, c.req.raw, c.env);
      const early = await throttled('oa-az-addr', bucket ?? 'none', bucket, requestId, now);
      if (early !== undefined) return early;
      const session = await liveSession(c, now);
      if (session === undefined)
        return withPanelHeaders(
          kit.panel.errorPage(401, 'Sign in again', 'Your session has ended. Sign in again from the app.'),
        );
      const limited = await throttled('oa-az-ses', session.sessionId, bucket, requestId, now, session);
      if (limited !== undefined) return limited;

      if (!isFormType(c.req.header('content-type'))) return page('invalid_request', {}, session);
      const text = await readCappedText(c.req.raw, MAX_FORM_BYTES);
      if (text === undefined) return page('invalid_request', {}, session);
      const form = new URLSearchParams(text);
      const one = (name: string): string | undefined => {
        const all = form.getAll(name);
        return all.length === 1 ? all[0] : undefined;
      };

      if (!(await csrfMatches(session.csrfSecret, one('_csrf')))) {
        await kit.panel.security.refused(
          refusalOf(deps, 'csrf.refused', session.user.id),
          'consent refused: missing or wrong CSRF token',
        );
        return withPanelHeaders(
          kit.panel.errorPage(
            403,
            'Request refused',
            'This form is no longer valid. Go back to the app and try again.',
            {},
            { name: session.user.name, role: session.user.role, csrf: session.csrf },
          ),
        );
      }

      const payload = await openAuthorizationRequest(
        deps.keyring,
        one(REQUEST_FIELD),
        session.sessionId,
        now,
      );
      if (payload === undefined) return page('request_expired', {}, session);
      const str = (v: unknown): v is string => typeof v === 'string';
      const { clientId, redirectUri, state, codeChallenge, resource, nonce } = payload;
      if (
        !str(nonce) ||
        !/^[0-9a-f]{32}$/.test(nonce) ||
        !str(clientId) ||
        !str(redirectUri) ||
        !str(codeChallenge) ||
        !str(resource) ||
        (state !== undefined && !str(state))
      )
        return page('request_expired', {}, session);
      const slug = slugFromResource(kit.origin, resource);
      if (slug === undefined) return page('request_expired', {}, session);

      const decision = one(DECISION_FIELD);
      if (decision !== 'approve' && decision !== 'deny') return page('invalid_request', {}, session);

      // The form is single-use (Approve and Deny alike): a double submit or a stale tab finds the nonce spent.
      const once = await hit(deps, 'oa-nonce', nonce, 1, OAUTH_REQUEST_TTL_MS, now);
      if (!once.allowed) return page('request_expired', {}, session);

      // The client again, from storage only (no fetch on a POST): it may have been disabled or have changed.
      const client = await storage.oauth.clients.byClientId(clientId);
      if (client === undefined) return page('invalid_client', {}, session);
      if (client.disabledAt !== undefined) return page('client_disabled', {}, session);
      if (!redirectUriMatches(client.redirectUris, redirectUri))
        return page('invalid_redirect_uri', {}, session);

      const access = await grantOn(session.user.id, slug);
      const base = { at: now, kind: 'auth' as const, userId: session.user.id, requestId };

      if (decision === 'deny') {
        await appendAudit(storage, logger, {
          ...base,
          action: OAuthAudit.deny,
          outcome: 'ok',
          ...(access === undefined ? {} : { workspaceId: access.workspace.id }),
        });
        return refusedRedirect(redirectUri, 'access_denied', 'The person did not allow access.', state);
      }

      if (client.kind === 'dcr' && !(await dcrEnabled(storage)))
        return refusedRedirect(
          redirectUri,
          'unauthorized_client',
          'This server does not accept this kind of client right now.',
          state,
        );
      if (access === undefined)
        return refusedRedirect(
          redirectUri,
          'access_denied',
          'You do not have access to this workspace.',
          state,
        );

      // Writes only when the client asked, the person ticked the box and every switch still allows it (re-read here).
      const writes =
        payload['write'] === true &&
        one(WRITES_FIELD) === '1' &&
        writesAllowed(access.workspace, access.grant);

      const code = newOAuthSecret('code', deps.random);
      try {
        await storage.oauth.consent(
          {
            userId: session.user.id,
            workspaceId: access.workspace.id,
            clientRowId: client.id,
            deviceName: sanitizeClientName(client.name) ?? 'Unnamed client',
            deviceHash: await newDeviceHash(deps.random),
            deviceExpiresAt: now + OAUTH_DEVICE_TTL_MS,
            maxLiveDevices: MAX_LIVE_DEVICE_TOKENS_PER_USER,
            ...(writes ? { writes: true } : {}),
            code: {
              hash: await hashToken(code),
              redirectUri,
              resource,
              codeChallenge,
              expiresAt: now + OAUTH_CODE_TTL_MS,
            },
          },
          now,
          {
            audit: {
              ...base,
              action: writes ? OAuthAudit.consentWrites : OAuthAudit.consent,
              outcome: 'ok',
              workspaceId: access.workspace.id,
            },
          },
        );
      } catch (error) {
        if (error instanceof StorageError && error.code === 'conflict')
          return error.message === 'device-cap'
            ? page('device_cap', {}, session)
            : refusedRedirect(redirectUri, 'access_denied', 'The access could not be granted.', state);
        throw error;
      }
      await storage.oauth.clients.touch(client.id, now);
      return redirectToClient(redirectUri, { code, state });
    }),
  );
}
