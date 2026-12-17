// SPDX-License-Identifier: Apache-2.0
// OAuth 2.1 authorization server of the team server (ADR-0023). Mounted from `createApp` only while OAuth is served:
// otherwise none of these paths exists and they answer the normal 404.
import {
  authorizationServerMetadata,
  createClientMetadataFetch,
  isWorkspaceSlug,
  protectedResourceMetadata,
} from '@mirakl-bridge/auth';
import type { FetchLike } from '@mirakl-bridge/core';
import type { AppDeps } from '../deps.ts';
import type { PanelKit } from '../panel/middleware.ts';
import { parsePublicUrl } from '../security.ts';
import { mountAuthorize } from './authorize.ts';
import type { OAuthApp, OAuthKit } from './context.ts';
import { isCorsPath, oauthJson, preflight, withCors } from './http.ts';
import { mountRegister } from './register.ts';
import { dcrEnabled, oauthServed } from './settings.ts';
import { mountToken } from './token.ts';

export { isCorsPath } from './http.ts';
export { dcrEnabled, OAuthAudit, oauthServed } from './settings.ts';

/** Whether a request to `path` skips the Origin check: a CORS path of an OAuth endpoint that is served. */
export function originExempt(deps: AppDeps, path: string): boolean {
  return oauthServed(deps.config) && isCorsPath(path);
}

export function mountOAuth(app: OAuthApp, deps: AppDeps, panel: PanelKit): void {
  if (!oauthServed(deps.config)) return;
  const origin = parsePublicUrl(deps.config.publicUrl).origin;
  const fetchLike: FetchLike = deps.clientMetadataFetch ?? ((url, init) => fetch(url, init));
  const kit: OAuthKit = {
    deps,
    origin,
    panel,
    metadataFetch: createClientMetadataFetch({
      fetch: fetchLike,
      testMode: deps.config.testMode,
      allowedHosts: deps.config.oauth?.clientHosts ?? [],
      ...(deps.resolvesToPrivate === undefined ? {} : { resolvesToPrivate: deps.resolvesToPrivate }),
    }),
  };

  // CORS: preflight and `Access-Control-Allow-Origin: *` (no credentials) on the endpoints browser-based clients call.
  const cors =
    (methods: string, enabled?: () => Promise<boolean>) =>
    async (c: Parameters<Parameters<OAuthApp['use']>[1]>[0], next: () => Promise<void>) => {
      if (c.req.method === 'OPTIONS') {
        if (enabled !== undefined && !(await enabled())) return c.notFound();
        return preflight(methods);
      }
      await next();
      c.res = withCors(c.res);
      return undefined;
    };
  app.use('/.well-known/oauth-authorization-server', cors('GET, OPTIONS'));
  app.use('/.well-known/oauth-protected-resource/w/:slug/mcp', cors('GET, OPTIONS'));
  app.use('/oauth/token', cors('POST, OPTIONS'));
  app.use('/oauth/revoke', cors('POST, OPTIONS'));
  app.use(
    '/oauth/register',
    cors('POST, OPTIONS', () => dcrEnabled(deps.storage)),
  );

  app.get('/.well-known/oauth-authorization-server', async () =>
    oauthJson(200, authorizationServerMetadata(origin, { dcr: await dcrEnabled(deps.storage) })),
  );
  app.get('/.well-known/oauth-protected-resource/w/:slug/mcp', (c) => {
    const slug = c.req.param('slug');
    if (!isWorkspaceSlug(slug)) return c.notFound();
    return oauthJson(200, protectedResourceMetadata(origin, slug));
  });

  mountAuthorize(app, kit);
  mountToken(app, kit);
  mountRegister(app, kit);
}
