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

export function registerScreens(app: Hono<{ Variables: AppVariables }>, kit: PanelKit, g: PanelGuards): void {
  const home =
    (area: 'account' | 'admin') =>
    (c: { get(key: 'session'): AppVariables['session'] }): Response => {
      const s = c.get('session');
      return htmlResponse(kit.pages.home({ user: { name: s.name, role: s.role }, csrf: s.csrf, area }));
    };
  app.get('/account', g.requireSession, (c) => home('account')(c));
  app.get('/admin', g.requireSession, g.requireRole('admin'), (c) => home('admin')(c));
}
