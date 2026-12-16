// SPDX-License-Identifier: Apache-2.0
// The panel's server side (ADR-0022): sign-in routes, guards and the signed-in screens, mounted from `createApp`.
import type { Hono } from 'hono';
import type { AppDeps } from '../deps.ts';
import type { AppVariables } from '../mcp.ts';
import { parsePublicUrl } from '../security.ts';
import { withPanelHeaders } from './http.ts';
import { createGuards, createPanelKit, type PanelGuards, type PanelKit } from './middleware.ts';
import { defaultPages } from './pages.ts';
import { registerAuthRoutes } from './routes.ts';
import { registerScreens } from './screens.ts';

export type { PanelRole, PanelSession } from './context.ts';
export { PANEL_CSP, safeReturn } from './http.ts';
export {
  createGuards,
  createPanelKit,
  type PanelGuards,
  type PanelKit,
  SESSION_REQUESTS_PER_MINUTE,
} from './middleware.ts';
export {
  type AuthPages,
  defaultPages,
  type PanelUser,
  type ProviderButton,
  type ProviderId,
  type SignInNotice,
} from './pages.ts';

/** Registers the panel on `app`: after the MCP, admin API and bootstrap routes, so they keep their paths. */
export function mountPanel(app: Hono<{ Variables: AppVariables }>, deps: AppDeps): PanelKit {
  const pub = parsePublicUrl(deps.config.publicUrl);
  const kit = createPanelKit(deps, pub.protocol === 'https:', deps.pages ?? defaultPages);
  // Every panel response carries the panel's headers, errors included.
  for (const path of ['/', '/auth/*', '/account', '/account/*', '/admin']) {
    app.use(path, async (c, next) => {
      await next();
      c.res = withPanelHeaders(c.res);
    });
  }
  const guards = createGuards(kit);
  registerAuthRoutes(app, kit, pub.origin);
  registerScreens(app, kit, guards);
  return kit;
}
