// SPDX-License-Identifier: Apache-2.0
// The admin API (P2-09), mounted by the app at /admin/api/v1. Safe on its own: admin bearer tokens only, JSON only,
// strict content type, capped bodies, per-token rate limit, every mutation audited first.
import type { SharedServices } from '@mirakl-bridge/core';
import { Hono } from 'hono';
import type { AppDeps } from '../deps.ts';
import { createRouter } from './api.ts';
import { bootstrapRoute } from './bootstrap-link.ts';
import { credentialRoutes } from './credentials.ts';
import { ApiError } from './errors.ts';
import { instanceRoutes } from './instances.ts';
import { oauthRoutes } from './oauth.ts';
import { personalKeyRoutes } from './personal-keys.ts';
import { tokenRoutes } from './tokens.ts';
import { userRoutes } from './users.ts';
import { workspaceRoutes } from './workspaces.ts';

export { bootstrapOwner } from './bootstrap.ts';
export { BOOTSTRAP_CODE_PATTERN, bootstrapPage } from './bootstrap-link.ts';

export function adminApi(deps: AppDeps, services: SharedServices): Hono {
  const app = new Hono();
  bootstrapRoute(app, deps);
  const router = createRouter(app, deps, services);
  userRoutes(router);
  instanceRoutes(router);
  credentialRoutes(router);
  workspaceRoutes(router);
  personalKeyRoutes(router);
  tokenRoutes(router);
  oauthRoutes(router);

  app.notFound((c) => {
    const err = new ApiError(404, 'MB_NOT_FOUND', 'There is no such admin API route.');
    c.header('cache-control', 'no-store');
    return c.json({ error: { code: err.code, message: err.message } }, 404);
  });
  app.onError((_e, c) => {
    c.header('cache-control', 'no-store');
    return c.json({ error: { code: 'MB_INTERNAL', message: 'Internal error.' } }, 500);
  });
  return app;
}
