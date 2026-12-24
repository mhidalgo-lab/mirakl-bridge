// SPDX-License-Identifier: Apache-2.0
// The guards of the panel's routes (ADR-0022). Compose them per route, in this order:
//   app.get('/admin/x', g.requireSession, g.requireRole('admin'), handler)
//   app.post('/admin/x', g.requireSession, g.requireRole('admin'), g.requireCsrf, g.requireRecentAuth, handler)
// After `requireSession`, `c.get('session')` is the `PanelSession`.
import {
  cookieNameFor,
  csrfMatches,
  isRecentAuth,
  loadSession,
  type SessionLimits,
} from '@mirakl-bridge/auth';
import { newRequestId, type SharedServices } from '@mirakl-bridge/core';
import type { Context, MiddlewareHandler } from 'hono';
import { routePath } from 'hono/route';
import type { AppDeps } from '../deps.ts';
import type { AppVariables } from '../mcp.ts';
import { createSecurityLog, type SecurityLog } from '../security-log.ts';
import { createSharedServices } from '../services.ts';
import type { PanelSession } from './context.ts';
import { clearCookie, htmlResponse, readCookie, redirectResponse, safeReturn } from './http.ts';
import { type AuthPages, defaultPages, type PanelUser } from './pages.ts';

export const SESSION_REQUESTS_PER_MINUTE = 120;
/** All of a person's sessions together: minting new sessions does not reset it. */
export const USER_REQUESTS_PER_MINUTE = 300;
const WINDOW_MS = 60_000;
const MAX_FORM_BYTES = 8192;

export interface PanelKit {
  readonly deps: AppDeps;
  /** The app's shared services (limits, caches): screens that probe a Mirakl credential use them. */
  readonly services: SharedServices;
  readonly pages: AuthPages;
  readonly secureCookies: boolean;
  readonly limits: SessionLimits;
  readonly sessionCookie: string;
  /** Where refusals leave their trace (P9-13). */
  readonly security: SecurityLog;
  /**
   * A full-page error through the injected renderer. With `user`, or when returned behind `requireSession`, the page
   * shows who is signed in and the sign-out button.
   */
  errorPage(
    status: number,
    title: string,
    message: string,
    headers?: Record<string, string>,
    user?: PanelUser,
  ): Response;
  /** The same page for `user`, when `res` is an error page of this kit without one; otherwise `res`. */
  signedIn(res: Response, user: PanelUser): Response;
}

export interface PanelGuards {
  /** Signed-in person with a live session, or a redirect to sign-in (GET) / a 401 page. Limits each session to 120 requests a minute. */
  readonly requireSession: MiddlewareHandler<{ Variables: AppVariables }>;
  /** `'admin'`: admins and owners; `'owner'`: owners only. Others get a 403 page. */
  requireRole(minimum: 'admin' | 'owner'): MiddlewareHandler<{ Variables: AppVariables }>;
  /** On POST (any method but GET and HEAD): the `_csrf` form field or `X-CSRF-Token` header must be this session's token. */
  readonly requireCsrf: MiddlewareHandler<{ Variables: AppVariables }>;
  /** The sign-in must be under ten minutes old, or the person is sent through `/auth/reauth?return=<path>`. */
  readonly requireRecentAuth: MiddlewareHandler<{ Variables: AppVariables }>;
}

export function createPanelKit(
  deps: AppDeps,
  secureCookies: boolean,
  pages: AuthPages,
  services: SharedServices = createSharedServices(deps),
): PanelKit {
  const identity = deps.config.identity;
  const limits: SessionLimits = {
    idleMs: identity?.sessionIdleMs ?? 30 * 60_000,
    maxMs: identity?.sessionMaxMs ?? 12 * 3_600_000,
  };
  // Error pages made without a person, so the session guard can add one: the page is rendered again, never edited.
  const anonymous = new WeakMap<
    Response,
    { status: number; title: string; message: string; headers: Record<string, string> }
  >();
  const errorPage: PanelKit['errorPage'] = (status, title, message, headers = {}, user) => {
    const res = htmlResponse(
      pages.error({ status, title, message, ...(user === undefined ? {} : { user }) }),
      status,
    );
    for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
    if (user === undefined) anonymous.set(res, { status, title, message, headers });
    return res;
  };
  return {
    deps,
    services,
    pages,
    secureCookies,
    limits,
    sessionCookie: cookieNameFor(secureCookies),
    security: createSecurityLog(deps),
    errorPage,
    signedIn(res, user) {
      const made = anonymous.get(res);
      return made === undefined ? res : errorPage(made.status, made.title, made.message, made.headers, user);
    },
  };
}

export const requestIdOf = (deps: AppDeps): string => newRequestId(deps.random);

/** A panel refusal of a signed-in person, for `SecurityLog.refused`. */
export const refusalOf = (deps: AppDeps, action: 'role.refused' | 'csrf.refused', userId: string) =>
  ({ action, kind: 'auth', userId, errorCode: 'MB_FORBIDDEN', requestId: requestIdOf(deps) }) as const;

/** The path and query of a request, for `?return=`. */
const here = (c: Context): string => {
  const u = new URL(c.req.url);
  return `${u.pathname}${u.search}`;
};

/** Reads a copy of the body up to `cap` bytes: false when it is longer (the request itself stays unread). */
async function withinCap(req: Request, cap: number): Promise<boolean> {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > cap) return false;
  const stream = req.clone().body;
  if (stream === null) return true;
  const reader = stream.getReader();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return true;
      total += value.byteLength;
      if (total > cap) return false;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** The path of a resource page for a form posted to `path`: a trailing action segment (not an id) is dropped. */
function resourcePath(path: string): string {
  // Connected apps has one page: every action on it comes back to it.
  if (/^\/admin\/oauth(\/|$)/.test(path)) return '/admin/oauth';
  const parts = path.split('/').filter((x) => x !== '');
  const last = parts[parts.length - 1] ?? '';
  if (parts.length >= 3 && !/^[a-z]{3}_[a-z2-7]{26}$/.test(last)) parts.pop();
  return `/${parts.join('/')}`;
}

/**
 * The redirect to `/auth/reauth` for a request whose sign-in is too old. The way back is always a GET panel path: the
 * request itself on a GET; on a POST the form's page, from the Referer when that is a same-origin panel path, else
 * the resource page derived from the request path. Both go through `safeReturn`.
 */
export function reauthRedirect(c: Context): Response {
  const url = new URL(c.req.url);
  let back = '';
  if (c.req.method === 'GET' || c.req.method === 'HEAD') {
    back = safeReturn(here(c), '');
  } else {
    const referer = c.req.header('referer');
    if (referer !== undefined) {
      try {
        const r = new URL(referer);
        if (r.origin === url.origin) back = safeReturn(`${r.pathname}${r.search}`, '');
      } catch {
        // not a URL: fall through to the derived page
      }
    }
    if (back === '') back = safeReturn(resourcePath(c.req.path), '');
  }
  return redirectResponse(`/auth/reauth${back === '' ? '' : `?return=${encodeURIComponent(back)}`}`);
}

export function createGuards(kit: PanelKit): PanelGuards {
  const { deps } = kit;
  const requireSession: PanelGuards['requireSession'] = async (c, next) => {
    const now = deps.clock.now();
    const cookie = readCookie(c.req.header('cookie'), kit.sessionCookie);
    const found = await loadSession(deps.storage, cookie, now, kit.limits);
    if (!found.ok) {
      const clear = cookie === undefined ? [] : [clearCookie(kit.sessionCookie, kit.secureCookies)];
      if (c.req.method === 'GET' || c.req.method === 'HEAD') {
        const notice = found.reason === 'expired' || found.reason === 'idle' ? 'expired' : undefined;
        const q = new URLSearchParams();
        if (notice !== undefined) q.set('notice', notice);
        const back = safeReturn(here(c), '');
        if (back !== '') q.set('return', back);
        const qs = q.toString();
        return redirectResponse(`/auth/sign-in${qs === '' ? '' : `?${qs}`}`, clear, 303);
      }
      const res = kit.errorPage(401, 'Sign in again', 'Your session has ended. Sign in again to continue.');
      for (const x of clear) res.headers.append('set-cookie', x);
      return res;
    }
    const user: PanelUser = { name: found.user.name, role: found.user.role, csrf: found.csrf };
    try {
      const bySession = await deps.storage.limits.hit(
        `ses:${found.session.id}`,
        SESSION_REQUESTS_PER_MINUTE,
        WINDOW_MS,
        now,
      );
      const byUser = bySession.allowed
        ? await deps.storage.limits.hit(`usr:${found.user.id}`, USER_REQUESTS_PER_MINUTE, WINDOW_MS, now)
        : bySession;
      const hit = bySession.allowed ? byUser : bySession;
      if (!hit.allowed) {
        const wait = Math.max(1, Math.ceil((hit.resetAt - now) / 1000));
        return kit.errorPage(
          429,
          'Slow down',
          `Too many requests. Try again in ${wait} seconds.`,
          { 'retry-after': String(wait) },
          user,
        );
      }
    } catch (error) {
      deps.logger.error('panel limit check failed', {
        error: error instanceof Error ? error.name : 'unknown',
      });
      return kit.errorPage(
        503,
        'Try again',
        'The server could not complete the check for your request.',
        { 'retry-after': '5' },
        user,
      );
    }
    const session: PanelSession = {
      sessionId: found.session.id,
      userId: found.user.id,
      name: found.user.name,
      role: found.user.role,
      csrf: found.csrf,
      authenticatedAt: found.session.authenticatedAt,
    };
    c.set('session', session);
    await next();
    const withUser = kit.signedIn(c.res, user);
    if (withUser !== c.res) c.res = withUser;
    return undefined;
  };

  const requireRole: PanelGuards['requireRole'] = (minimum) => async (c, next) => {
    const role = c.get('session').role;
    const ok = minimum === 'owner' ? role === 'owner' : role === 'owner' || role === 'admin';
    if (!ok) {
      await kit.security.refused(
        refusalOf(deps, 'role.refused', c.get('session').userId),
        'panel request refused: the role does not allow it',
        // The route's pattern, never the path the caller typed.
        { role, required: minimum, route: routePath(c) },
      );
      return kit.errorPage(403, 'Not allowed', 'Your role does not allow this. Ask an owner of this server.');
    }
    await next();
    return undefined;
  };

  const requireCsrf: PanelGuards['requireCsrf'] = async (c, next) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD') {
      await next();
      return undefined;
    }
    let presented = c.req.header('x-csrf-token');
    if (presented === undefined) {
      const type = c.req.header('content-type') ?? '';
      if (/^application\/x-www-form-urlencoded/i.test(type) || /^multipart\/form-data/i.test(type)) {
        // The cap is enforced on the bytes actually read (a chunked body has no Content-Length to trust).
        if (!(await withinCap(c.req.raw, MAX_FORM_BYTES * 8)))
          return kit.errorPage(413, 'Too large', 'The request is larger than this server accepts.');
        const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
        const v = form['_csrf'];
        if (typeof v === 'string') presented = v;
      }
    }
    const cookie = readCookie(c.req.header('cookie'), kit.sessionCookie);
    const secret = cookie?.slice(cookie.indexOf('.') + 1);
    // The token is the HMAC of this session's secret, so a token of another session never matches.
    if (secret === undefined || !(await csrfMatches(secret, presented))) {
      await kit.security.refused(
        refusalOf(deps, 'csrf.refused', c.get('session').userId),
        'panel request refused: missing or wrong CSRF token',
        { route: routePath(c) },
      );
      return kit.errorPage(
        403,
        'Request refused',
        'This form is no longer valid. Go back, reload the page and try again.',
      );
    }
    await next();
    return undefined;
  };

  const requireRecentAuth: PanelGuards['requireRecentAuth'] = async (c, next) => {
    if (isRecentAuth(c.get('session').authenticatedAt, deps.clock.now())) {
      await next();
      return undefined;
    }
    return reauthRedirect(c);
  };

  return { requireSession, requireRole, requireCsrf, requireRecentAuth };
}

export { defaultPages };
