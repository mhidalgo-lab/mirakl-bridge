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
import type { AppDeps } from '../deps.ts';
import type { AppVariables } from '../mcp.ts';
import { createSharedServices } from '../services.ts';
import type { PanelSession } from './context.ts';
import { clearCookie, htmlResponse, readCookie, redirectResponse, safeReturn } from './http.ts';
import { type AuthPages, defaultPages } from './pages.ts';

export const SESSION_REQUESTS_PER_MINUTE = 120;
const WINDOW_MS = 60_000;
const MAX_FORM_BYTES = 8192;

export interface PanelKit {
  readonly deps: AppDeps;
  readonly pages: AuthPages;
  readonly secureCookies: boolean;
  readonly limits: SessionLimits;
  readonly sessionCookie: string;
  /** The app's shared upstream services (limiters, token cache, gate): screens that call Mirakl use these. */
  readonly services: SharedServices;
  /** A full-page error through the injected renderer. */
  errorPage(status: number, title: string, message: string, headers?: Record<string, string>): Response;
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
  return {
    deps,
    pages,
    secureCookies,
    limits,
    sessionCookie: cookieNameFor(secureCookies),
    services,
    errorPage(status, title, message, headers = {}) {
      const res = htmlResponse(pages.error({ status, title, message }), status);
      for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
      return res;
    },
  };
}

export const requestIdOf = (deps: AppDeps): string => newRequestId(deps.random);

/** The path and query of a request, for `?return=`. */
const here = (c: Context): string => {
  const u = new URL(c.req.url);
  return `${u.pathname}${u.search}`;
};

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
    try {
      const hit = await deps.storage.limits.hit(
        `ses:${found.session.id}`,
        SESSION_REQUESTS_PER_MINUTE,
        WINDOW_MS,
        now,
      );
      if (!hit.allowed) {
        const wait = Math.max(1, Math.ceil((hit.resetAt - now) / 1000));
        return kit.errorPage(429, 'Slow down', `Too many requests. Try again in ${wait} seconds.`, {
          'retry-after': String(wait),
        });
      }
    } catch (error) {
      deps.logger.error('panel limit check failed', {
        error: error instanceof Error ? error.name : 'unknown',
      });
      return kit.errorPage(503, 'Try again', 'The server could not complete the check for your request.', {
        'retry-after': '5',
      });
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
    return undefined;
  };

  const requireRole: PanelGuards['requireRole'] = (minimum) => async (c, next) => {
    const role = c.get('session').role;
    const ok = minimum === 'owner' ? role === 'owner' : role === 'owner' || role === 'admin';
    if (!ok)
      return kit.errorPage(403, 'Not allowed', 'Your role does not allow this. Ask an owner of this server.');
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
        const length = Number(c.req.header('content-length') ?? '0');
        if (Number.isFinite(length) && length <= MAX_FORM_BYTES * 8) {
          const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
          const v = form['_csrf'];
          if (typeof v === 'string') presented = v;
        }
      }
    }
    const cookie = readCookie(c.req.header('cookie'), kit.sessionCookie);
    const secret = cookie?.slice(cookie.indexOf('.') + 1);
    // The token is the HMAC of this session's secret, so a token of another session never matches.
    if (secret === undefined || !(await csrfMatches(secret, presented)))
      return kit.errorPage(
        403,
        'Request refused',
        'This form is no longer valid. Go back, reload the page and try again.',
      );
    await next();
    return undefined;
  };

  const requireRecentAuth: PanelGuards['requireRecentAuth'] = async (c, next) => {
    if (isRecentAuth(c.get('session').authenticatedAt, deps.clock.now())) {
      await next();
      return undefined;
    }
    const get = c.req.method === 'GET' || c.req.method === 'HEAD';
    const back = get ? safeReturn(here(c), '') : '';
    return redirectResponse(`/auth/reauth${back === '' ? '' : `?return=${encodeURIComponent(back)}`}`);
  };

  return { requireSession, requireRole, requireCsrf, requireRecentAuth };
}

export { defaultPages };
