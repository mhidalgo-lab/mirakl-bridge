// SPDX-License-Identifier: Apache-2.0
// The team server as one Hono app (P2-06): `/healthz`, `/w/<slug>/mcp`, `/admin/api/v1/*`, the one-time `/admin/bootstrap` page (ADR-0021), and, only with
// `MB_PUBLIC_CATALOGUE`, `/catalogue/mcp` (ADR-0032). Built from
// `AppDeps` only; the host (Node `serve` command, Phase 3 Worker) serves `app.fetch`.

import { assetResponse } from '@mirakl-bridge/admin-ui';
import { isLoopbackEndpoint } from '@mirakl-bridge/core';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { adminApi, bootstrapPage } from './admin/index.ts';
import { CATALOGUE_MAX_BODY_BYTES, CATALOGUE_PATH, catalogueRateLimit, catalogueRoute } from './catalogue.ts';
import { HttpCode } from './codes.ts';
import type { AppDeps } from './deps.ts';
import { errorResponse } from './http.ts';
import { type AppVariables, buildCatalogue, mcpRoute } from './mcp.ts';
import { mountOAuth, originExempt } from './oauth/index.ts';
import { mountPanel } from './panel/index.ts';
import { checkHostAndOrigin, parsePublicUrl, plainHttpRefusal, withSecurityHeaders } from './security.ts';
import { createSecurityLog } from './security-log.ts';
import { createSharedServices } from './services.ts';

class RequestTimeout extends Error {}

export function createApp(deps: AppDeps): Hono<{ Variables: AppVariables }> {
  const pub = parsePublicUrl(deps.config.publicUrl);
  if (
    deps.endpointOverride !== undefined &&
    !(deps.config.testMode && isLoopbackEndpoint(deps.endpointOverride))
  )
    throw new Error('endpointOverride is only allowed in test mode and only to a loopback address.');
  const services = createSharedServices(deps); // once per app
  const catalogue = buildCatalogue();
  const publicCatalogue = deps.config.publicCatalogue === true;
  const app = new Hono<{ Variables: AppVariables }>();

  // Outermost: security headers on every response, errors included.
  app.use('*', async (c, next) => {
    await next();
    const path = new URL(c.req.url).pathname;
    c.res = withSecurityHeaders(c.res, pub, path.startsWith('/assets/'));
  });

  const security = createSecurityLog(deps);
  // DNS-rebinding defence (L-205), then plain http (ADR-0038). /healthz is exempt: it reveals nothing and orchestrators
  // and load balancers call it by address, often without TLS.
  app.use('*', async (c, next) => {
    if (new URL(c.req.url).pathname !== '/healthz') {
      const refusal = checkHostAndOrigin(
        pub,
        c.req.header('host') ?? new URL(c.req.url).host,
        // The OAuth endpoints browser-based clients call from their own origin skip the Origin check (ADR-0023).
        originExempt(deps, c.req.path) ? null : (c.req.header('origin') ?? null),
      );
      if (refusal !== undefined) {
        // Nothing of the request goes into the line: both headers are the caller's text.
        if (refusal.status === 421)
          security.anonymous('host', 'request refused: the Host header is not the host of the public URL');
        else security.anonymous('origin', 'request refused: the Origin header is not the public origin');
        return refusal;
      }
      if (pub.protocol === 'https:' && deps.reportsPlainHttp?.(c.req.raw, c.env) === true) {
        security.anonymous(
          'plain-http',
          'request refused: a trusted proxy sent X-Forwarded-Proto: http. If clients do use https, make the proxy send the scheme the client used (nginx: proxy_set_header X-Forwarded-Proto $scheme on the TLS server; behind another TLS proxy, pass its header on) or remove the header. A token sent over http must be revoked.',
        );
        return plainHttpRefusal();
      }
    }
    await next();
  });

  // Per-request time limit, with an abort signal the MCP call receives.
  app.use('*', async (c, next) => {
    const controller = new AbortController();
    c.set('signal', controller.signal);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new RequestTimeout());
      }, deps.config.requestTimeoutMs);
    });
    const run = next();
    run.catch(() => undefined);
    // On Workers, work still running when the response goes out (a timed-out call's lease release and audit rows) or
    // when the client goes away is cancelled unless registered: hand it to waitUntil. Node has no execution context.
    try {
      c.executionCtx.waitUntil(run.catch(() => undefined));
    } catch {
      // no execution context: the process keeps running
    }
    try {
      await Promise.race([run, timeout]);
    } finally {
      clearTimeout(timer);
    }
  });

  // Request body cap, enforced while the body is read. The public catalogue, when on, is left out: it has a smaller
  // cap of its own behind its rate limiter (below), and this one would buffer up to 1 MiB before either.
  const bodyCap = bodyLimit({
    maxSize: deps.config.maxRequestBytes,
    onError: () =>
      errorResponse(413, HttpCode.PayloadTooLarge, 'The request is larger than this server accepts.', {
        hint: 'Send a smaller request.',
      }),
  });
  app.use('*', (c, next) => (publicCatalogue && c.req.path === CATALOGUE_PATH ? next() : bodyCap(c, next)));

  app.get('/healthz', (c) => c.text('ok'));
  // Not mounted when off, so the path answers like any unknown one (ADR-0032).
  if (publicCatalogue) {
    // The rate limiter first, so a refused request has none of its body read; then the cap.
    app.use(
      CATALOGUE_PATH,
      catalogueRateLimit(deps),
      bodyLimit({
        maxSize: CATALOGUE_MAX_BODY_BYTES,
        onError: () =>
          errorResponse(413, HttpCode.PayloadTooLarge, 'The request is larger than this endpoint accepts.'),
      }),
    );
    app.all(CATALOGUE_PATH, catalogueRoute(deps));
  }
  app.all('/w/:slug/mcp', mcpRoute(deps, services, catalogue));
  app.get('/admin/bootstrap', () => bootstrapPage(deps));
  app.get(
    '/assets/:file',
    (c) => assetResponse(new URL(c.req.url).pathname) ?? errorResponse(404, 'MB_NOT_FOUND', 'Not found.'),
  );
  app.route('/admin/api/v1', adminApi(deps, services));

  const panel = mountPanel(app, deps, services);
  mountOAuth(app, deps, panel);

  app.notFound(() => errorResponse(404, 'MB_NOT_FOUND', 'Not found.'));
  app.onError((error) => {
    if (error instanceof RequestTimeout)
      return errorResponse(504, HttpCode.RequestTimeout, 'The request took longer than this server allows.', {
        hint: 'Ask for less data and try again.',
      });
    // Never the error's own text: it may hold a value from the request or from upstream.
    deps.logger.error('unhandled error', { error });
    return errorResponse(500, 'MB_INTERNAL', 'The server could not complete the request.');
  });
  return app;
}
