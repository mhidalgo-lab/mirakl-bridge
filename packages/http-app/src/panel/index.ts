// SPDX-License-Identifier: Apache-2.0
// The panel's server side (ADR-0022): sign-in routes, guards and the signed-in screens, mounted from `createApp`.
import { authPages } from '@mirakl-bridge/admin-ui';
import type { SharedServices } from '@mirakl-bridge/core';
import type { Hono } from 'hono';
import type { AppDeps } from '../deps.ts';
import type { AppVariables } from '../mcp.ts';
import { parsePublicUrl } from '../security.ts';
import { withPanelHeaders } from './http.ts';
import { createGuards, createPanelKit, type PanelGuards, type PanelKit } from './middleware.ts';
import { registerAuthRoutes } from './routes.ts';
import { registerScreens } from './screens.ts';

export type { PanelRole, PanelSession } from './context.ts';
export { PANEL_CSP, safeReturn } from './http.ts';
export {
  createGuards,
  createPanelKit,
  type PanelGuards,
  type PanelKit,
  reauthRedirect,
  SESSION_REQUESTS_PER_MINUTE,
  USER_REQUESTS_PER_MINUTE,
} from './middleware.ts';
export {
  type AuthPages,
  defaultPages,
  type PanelUser,
  type ProviderButton,
  type ProviderId,
  type SignInNotice,
} from './pages.ts';

/** Whether a path is one of the panel's pages (ADR-0022 URLs), as opposed to the API, MCP, bootstrap or asset routes. */
export function isPanelPath(path: string): boolean {
  if (path === '/admin/bootstrap' || path === '/admin/api' || path.startsWith('/admin/api/')) return false;
  return (
    path === '/' ||
    path.startsWith('/auth/') ||
    path === '/account' ||
    path.startsWith('/account/') ||
    path === '/admin' ||
    path.startsWith('/admin/')
  );
}

/** Registers the panel on `app`: after the MCP, admin API and bootstrap routes, so they keep their paths. */
export function mountPanel(
  app: Hono<{ Variables: AppVariables }>,
  deps: AppDeps,
  services?: SharedServices,
): PanelKit {
  const pub = parsePublicUrl(deps.config.publicUrl);
  const kit = createPanelKit(deps, pub.protocol === 'https:', deps.pages ?? authPages, services);
  // Every panel response carries the panel's headers, errors included.
  // The admin API and the first-owner page under /admin keep their own headers.
  app.use('*', async (c, next) => {
    await next();
    // The decoded path, as routing sees it: `/%61ccount` is `/account` and gets the panel's headers too.
    if (isPanelPath(c.req.path)) c.res = withPanelHeaders(c.res);
  });
  const guards = createGuards(kit);
  registerAuthRoutes(app, kit, pub.origin);
  registerScreens(app, kit, guards);
  return kit;
}
