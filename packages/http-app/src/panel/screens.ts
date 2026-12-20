// SPDX-License-Identifier: Apache-2.0
// The signed-in screens. Today only placeholders; the account and admin screens (P4-03 and later) register their routes
// here, behind the guards:
//   app.get('/account/...', g.requireSession, handler)
//   app.get('/admin/...',   g.requireSession, g.requireRole('admin'), handler)
//   app.post('/admin/...',  g.requireSession, g.requireRole('admin'), g.requireCsrf, g.requireRecentAuth, handler)
import type { Hono } from 'hono';
import type { AppVariables } from '../mcp.ts';
import { htmlResponse } from './http.ts';
import type { PanelGuards, PanelKit } from './middleware.ts';
import { registerAccountScreens } from './screens/account.ts';
import { registerApprovalScreens } from './screens/approvals.ts';
import { registerAuditScreens } from './screens/audit.ts';
import { registerOAuthScreens } from './screens/oauth.ts';
import { registerPeopleScreens } from './screens/people.ts';
import { registerResourcesScreens } from './screens/resources.ts';

export function registerScreens(app: Hono<{ Variables: AppVariables }>, kit: PanelKit, g: PanelGuards): void {
  const home =
    (area: 'account' | 'admin') =>
    (c: { get(key: 'session'): AppVariables['session'] }): Response => {
      const s = c.get('session');
      return htmlResponse(kit.pages.home({ user: { name: s.name, role: s.role }, csrf: s.csrf, area }));
    };
  app.get('/admin', g.requireSession, g.requireRole('admin'), (c) => home('admin')(c));
  // One file per area (P4-04 resources and people, P4-05 audit and usage, P4-06/P4-07 account).
  registerResourcesScreens(app, kit, g);
  registerPeopleScreens(app, kit, g);
  registerAuditScreens(app, kit, g);
  registerOAuthScreens(app, kit, g);
  registerAccountScreens(app, kit, g);
  registerApprovalScreens(app, kit, g);
}
