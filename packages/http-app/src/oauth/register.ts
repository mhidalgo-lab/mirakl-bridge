// SPDX-License-Identifier: Apache-2.0
// `POST /oauth/register` (RFC 7591, ADR-0023): Dynamic Client Registration, only while the owner's switch is on.
// A full registry answers 503 `temporarily_unavailable` (RFC 7591 has no error for it) and nothing is written.
import {
  hashToken,
  MAX_DCR_CLIENTS,
  newDcrClientId,
  newOAuthSecret,
  validateRegistrationRequest,
} from '@mirakl-bridge/auth';
import { newRequestId } from '@mirakl-bridge/core';
import { StorageError } from '@mirakl-bridge/storage';
import type { OAuthApp, OAuthKit } from './context.ts';
import { isJsonType, oauthError, oauthJson, rateLimited, readCappedText } from './http.ts';
import { bucketOf, hit, OAUTH_LIMITS, recordRefusal, WINDOWS } from './limits.ts';
import { dcrEnabled, OAuthAudit } from './settings.ts';

const MAX_BODY_BYTES = 16 * 1024;

export function mountRegister(app: OAuthApp, kit: OAuthKit): void {
  const { deps } = kit;
  app.post('/oauth/register', async (c) => {
    // Switched off: the endpoint does not exist.
    if (!(await dcrEnabled(deps.storage))) return c.notFound();
    const requestId = newRequestId(deps.random);
    const now = deps.clock.now();
    try {
      const bucket = bucketOf(deps, c.req.raw, c.env);
      // Without a usable address every caller shares the `none` bucket: registration cannot be flooded through a proxy
      // the host does not trust (the cost is that those callers then share the 10 an hour).
      const h = await hit(deps, 'oa-reg', bucket ?? 'none', OAUTH_LIMITS.registerPerHour, WINDOWS.hour, now);
      if (!h.allowed) {
        await recordRefusal(deps, 'rate_limited_register', bucket, now, requestId);
        return rateLimited(h.retryAfterSeconds);
      }
      if (!isJsonType(c.req.header('content-type')))
        return oauthError('invalid_client_metadata', { status: 415, description: 'Send application/json.' });
      const text = await readCappedText(c.req.raw, MAX_BODY_BYTES);
      if (text === undefined)
        return oauthError('invalid_client_metadata', { status: 413, description: 'The body is too large.' });
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return oauthError('invalid_client_metadata');
      }
      const checked = validateRegistrationRequest(json, { testMode: deps.config.testMode });
      if (!checked.ok) return oauthError(checked.code);
      const meta = checked.value;
      const confidential = meta.authMethod !== 'none';
      const secret = confidential ? newOAuthSecret('client_secret', deps.random) : undefined;
      const clientId = newDcrClientId(deps.random);
      let row: Awaited<ReturnType<typeof deps.storage.oauth.clients.registerDcr>>;
      try {
        row = await deps.storage.oauth.clients.registerDcr(
          {
            clientId,
            ...(meta.name === undefined ? {} : { name: meta.name }),
            redirectUris: meta.redirectUris,
            authMethod: meta.authMethod,
            ...(secret === undefined ? {} : { secretHash: await hashToken(secret) }),
          },
          now,
          {
            maxClients: MAX_DCR_CLIENTS,
            audit: { at: now, kind: 'auth', action: OAuthAudit.register, outcome: 'ok', requestId },
          },
        );
      } catch (error) {
        if (error instanceof StorageError && error.code === 'conflict') {
          await recordRefusal(deps, 'registry_full', bucket, now, requestId);
          return oauthError('temporarily_unavailable', {
            status: 503,
            retryAfterSeconds: 3600,
            description: 'This server is not taking new app registrations right now.',
          });
        }
        throw error;
      }
      return oauthJson(201, {
        client_id: row.clientId,
        client_id_issued_at: Math.floor(row.createdAt / 1000),
        ...(secret === undefined ? {} : { client_secret: secret, client_secret_expires_at: 0 }),
        redirect_uris: row.redirectUris,
        ...(row.name === undefined ? {} : { client_name: row.name }),
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: row.authMethod,
      });
    } catch (error) {
      deps.logger.error('oauth registration failed', {
        requestId,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return oauthError('temporarily_unavailable', { status: 503, retryAfterSeconds: 5 });
    }
  });
}
