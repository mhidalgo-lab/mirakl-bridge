// SPDX-License-Identifier: Apache-2.0
// `POST /oauth/token` and `POST /oauth/revoke` (RFC 6749, RFC 7009, RFC 8707; ADR-0023). Both are called by clients, not
// browsers of ours: no cookie, CORS open, abuse-limited per address and per client, failed credentials counted toward the
// authentication-failure limit.
import {
  type GracePair,
  grantedScope,
  hashToken,
  newOAuthSecret,
  OAUTH_ACCESS_TTL_MS,
  OAUTH_REFRESH_GRACE_MS,
  OAUTH_REFRESH_TTL_MS,
  openGrace,
  parseRevocationRequest,
  parseTokenRequest,
  resourceFor,
  sealGrace,
  type TokenErrorCode,
  verifyPkceS256,
} from '@mirakl-bridge/auth';
import { newRequestId } from '@mirakl-bridge/core';
import type { NewAuditRecord, OAuthTokenPair, TokenRecord } from '@mirakl-bridge/storage';
import { appendAudit } from '../audit.ts';
import { authenticateClient } from './clients.ts';
import type { OAuthApp, OAuthCtx, OAuthKit } from './context.ts';
import {
  isFormType,
  type OAuthErrorCode,
  oauthError,
  oauthJson,
  rateLimited,
  readCappedText,
} from './http.ts';
import { blockedFor, bucketOf, hit, OAUTH_LIMITS, recordFailure, recordRefusal, WINDOWS } from './limits.ts';
import { OAuthAudit } from './settings.ts';

const MAX_FORM_BYTES = 8 * 1024;
const REFRESH_ROW_MS = 3_600_000;

interface Minted {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly pair: OAuthTokenPair;
  readonly grace: GracePair;
}

async function mint(kit: OAuthKit, now: number): Promise<Minted> {
  const accessToken = newOAuthSecret('access', kit.deps.random);
  const refreshToken = newOAuthSecret('refresh', kit.deps.random);
  const accessExpiresAt = now + OAUTH_ACCESS_TTL_MS;
  const refreshExpiresAt = now + OAUTH_REFRESH_TTL_MS;
  return {
    accessToken,
    refreshToken,
    pair: {
      accessHash: await hashToken(accessToken),
      accessExpiresAt,
      refreshHash: await hashToken(refreshToken),
      refreshExpiresAt,
    },
    grace: { accessToken, refreshToken, accessExpiresAt, refreshExpiresAt },
  };
}

function tokenResponse(p: GracePair, now: number, writes: boolean): Response {
  return oauthJson(200, {
    access_token: p.accessToken,
    token_type: 'Bearer',
    expires_in: Math.max(0, Math.floor((p.accessExpiresAt - now) / 1000)),
    refresh_token: p.refreshToken,
    scope: grantedScope(undefined, writes),
  });
}

const authRow = (
  now: number,
  action: string,
  outcome: NewAuditRecord['outcome'],
  device: TokenRecord,
  requestId: string,
  errorCode?: string,
): NewAuditRecord => ({
  at: now,
  kind: 'auth',
  action,
  outcome,
  userId: device.userId,
  tokenId: device.id,
  ...(device.workspaceId === undefined ? {} : { workspaceId: device.workspaceId }),
  ...(errorCode === undefined ? {} : { errorCode }),
  requestId,
});

/** What both endpoints do before reading a parameter: limits per address, the failure block, the capped form. */
async function admit(
  kit: OAuthKit,
  c: OAuthCtx,
  requestId: string,
  now: number,
): Promise<{ ok: true; form: URLSearchParams; bucket: string | undefined } | { ok: false; res: Response }> {
  const { deps } = kit;
  if (!isFormType(c.req.header('content-type')))
    return {
      ok: false,
      res: oauthError('invalid_request', {
        status: 415,
        description: 'Send application/x-www-form-urlencoded.',
      }),
    };
  const bucket = bucketOf(deps, c.req.raw, c.env);
  if (bucket !== undefined) {
    const h = await hit(
      deps,
      'oa-tok-addr',
      bucket,
      OAUTH_LIMITS.tokenPerAddressPerMinute,
      WINDOWS.minute,
      now,
    );
    if (!h.allowed) {
      await recordRefusal(deps, 'rate_limited_address', bucket, now, requestId);
      return { ok: false, res: rateLimited(h.retryAfterSeconds) };
    }
  }
  const wait = await blockedFor(deps, bucket, now);
  if (wait !== undefined) {
    await recordRefusal(deps, 'blocked_address', bucket, now, requestId);
    return { ok: false, res: rateLimited(wait) };
  }
  const text = await readCappedText(c.req.raw, MAX_FORM_BYTES);
  if (text === undefined)
    return {
      ok: false,
      res: oauthError('invalid_request', { status: 413, description: 'The body is too large.' }),
    };
  return { ok: true, form: new URLSearchParams(text), bucket };
}

async function clientLimited(
  kit: OAuthKit,
  clientRowId: string,
  bucket: string | undefined,
  requestId: string,
  now: number,
): Promise<Response | undefined> {
  // Per client AND address bucket: the client id of a public client is public, so a counter shared by every caller
  // would be charged by strangers. Without an address the client-only key is used (behind a proxy the host does not
  // trust all callers of a client then share it).
  const h = await hit(
    kit.deps,
    'oa-tok-cli',
    bucket === undefined ? clientRowId : `${clientRowId}|${bucket}`,
    OAUTH_LIMITS.tokenPerClientPerMinute,
    WINDOWS.minute,
    now,
  );
  if (h.allowed) return undefined;
  await recordRefusal(kit.deps, 'rate_limited_client', bucket, now, requestId);
  return rateLimited(h.retryAfterSeconds);
}

export function mountToken(app: OAuthApp, kit: OAuthKit): void {
  const { deps } = kit;
  const { storage, logger } = deps;

  async function guarded(fn: (requestId: string, now: number) => Promise<Response>) {
    const requestId = newRequestId(deps.random);
    try {
      return await fn(requestId, deps.clock.now());
    } catch (error) {
      logger.error('oauth request failed', {
        requestId,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return oauthError('temporarily_unavailable', { status: 503, retryAfterSeconds: 5 });
    }
  }

  /** A refused credential: counted, audited once a minute, answered as RFC 6749 asks. */
  async function refuse(
    error: OAuthErrorCode,
    bucket: string | undefined,
    requestId: string,
    now: number,
    opts: { basic?: boolean } = {},
  ): Promise<Response> {
    await recordFailure(deps, bucket, error, now, requestId);
    return oauthError(error, opts);
  }

  const failure = (code: TokenErrorCode, basic: boolean): Response => oauthError(code, { basic });

  /**
   * A refresh is a successful authentication (ASVS 16.3.1), but a client may rotate in a loop, as fast as this
   * endpoint's per-minute limits let it: one row per device and hour. The tokens are already rotated here, so this
   * never fails the answer.
   */
  async function recordRefresh(device: TokenRecord, requestId: string, now: number): Promise<void> {
    try {
      if (!(await storage.limits.hit(`rf:${device.id}`, 1, REFRESH_ROW_MS, now)).allowed) return;
      await appendAudit(storage, logger, authRow(now, OAuthAudit.refresh, 'ok', device, requestId));
    } catch (error) {
      logger.error('could not record a token refresh', { requestId, error });
    }
  }

  // ---- /oauth/token -----------------------------------------------------------------------------------------------

  app.post('/oauth/token', (c) =>
    guarded(async (requestId, now) => {
      const admitted = await admit(kit, c, requestId, now);
      if (!admitted.ok) return admitted.res;
      const { form, bucket } = admitted;
      const header = c.req.header('authorization') ?? null;
      const basic = header !== null;
      const parsed = parseTokenRequest(form, header);
      if (!parsed.ok) {
        if (parsed.error === 'invalid_client' || parsed.error === 'invalid_grant')
          return refuse(parsed.error, bucket, requestId, now, { basic });
        return failure(parsed.error, basic);
      }
      const req = parsed.value;
      const client = await authenticateClient(kit, req.client);
      if (client === undefined) return refuse('invalid_client', bucket, requestId, now, { basic });
      const limited = await clientLimited(kit, client.id, bucket, requestId, now);
      if (limited !== undefined) return limited;

      if (req.grantType === 'authorization_code') {
        const codeHash = await hashToken(req.code);
        const code = await storage.oauth.getCode(codeHash);
        if (code === undefined || code.clientRowId !== client.id)
          return refuse('invalid_grant', bucket, requestId, now);
        const minted = await mint(kit, now);
        if (code.usedAt !== undefined) {
          // A code used twice: redeeming it again revokes the device it made (RFC 6749 section 4.1.2).
          const again = await storage.oauth.redeemCode(codeHash, client.id, minted.pair, now);
          const device = await storage.tokens.get(code.deviceId);
          if (again.outcome === 'reused' && device !== undefined)
            await appendAudit(
              storage,
              logger,
              authRow(now, OAuthAudit.replay, 'refused', device, requestId, 'code_reuse'),
            );
          return refuse('invalid_grant', bucket, requestId, now);
        }
        if (now >= code.expiresAt || req.redirectUri !== code.redirectUri)
          return refuse('invalid_grant', bucket, requestId, now);
        if (req.resource !== undefined && req.resource !== code.resource)
          return refuse('invalid_target', bucket, requestId, now);
        if (!(await verifyPkceS256(req.codeVerifier, code.codeChallenge)))
          return refuse('invalid_grant', bucket, requestId, now);
        const device = await storage.tokens.get(code.deviceId);
        if (device === undefined) return refuse('invalid_grant', bucket, requestId, now);
        const done = await storage.oauth.redeemCode(codeHash, client.id, minted.pair, now, {
          audit: authRow(now, OAuthAudit.code, 'ok', device, requestId),
        });
        if (done.outcome === 'reused')
          // Two concurrent exchanges of one code: the loser revoked the device, and is recorded like a sequential reuse.
          await appendAudit(
            storage,
            logger,
            authRow(now, OAuthAudit.replay, 'refused', device, requestId, 'code_reuse'),
          );
        if (done.outcome !== 'redeemed') return refuse('invalid_grant', bucket, requestId, now);
        await storage.oauth.clients.touch(client.id, now);
        return tokenResponse(minted.grace, now, device.writes);
      }

      // refresh_token
      const oldHash = await hashToken(req.refreshToken);
      const old = await storage.oauth.getToken(oldHash);
      if (old === undefined || old.kind !== 'refresh' || old.clientRowId !== client.id)
        return refuse('invalid_grant', bucket, requestId, now);
      const device = await storage.tokens.get(old.deviceId);
      if (device === undefined || device.workspaceId === undefined)
        return refuse('invalid_grant', bucket, requestId, now);
      if (req.resource !== undefined) {
        const ws = await storage.workspaces.get(device.workspaceId);
        if (ws === undefined || req.resource !== resourceFor(kit.origin, ws.slug))
          return refuse('invalid_target', bucket, requestId, now);
      }
      const minted = await mint(kit, now);
      const sealed = await sealGrace(deps.keyring, minted.grace, oldHash, now);
      const out = await storage.oauth.rotate(
        oldHash,
        client.id,
        minted.pair,
        { sealed, until: now + OAUTH_REFRESH_GRACE_MS },
        now,
        { replayAudit: authRow(now, OAuthAudit.replay, 'refused', device, requestId, 'invalid_grant') },
      );
      if (out.outcome === 'rotated') {
        await storage.oauth.clients.touch(client.id, now);
        await recordRefresh(device, requestId, now);
        return tokenResponse(minted.grace, now, device.writes);
      }
      if (out.outcome === 'grace') {
        const pair = await openGrace(deps.keyring, out.graceSealed, oldHash, now);
        if (pair !== undefined) return tokenResponse(pair, now, device.writes);
      }
      return refuse('invalid_grant', bucket, requestId, now);
    }),
  );

  // ---- /oauth/revoke ----------------------------------------------------------------------------------------------

  app.post('/oauth/revoke', (c) =>
    guarded(async (requestId, now) => {
      const admitted = await admit(kit, c, requestId, now);
      if (!admitted.ok) return admitted.res;
      const { form, bucket } = admitted;
      const header = c.req.header('authorization') ?? null;
      const basic = header !== null;
      const parsed = parseRevocationRequest(form, header);
      if (!parsed.ok) {
        if (parsed.error === 'invalid_client')
          return refuse('invalid_client', bucket, requestId, now, { basic });
        return failure(parsed.error, basic);
      }
      const req = parsed.value;
      const client = await authenticateClient(kit, req.client);
      if (client === undefined) return refuse('invalid_client', bucket, requestId, now, { basic });
      const limited = await clientLimited(kit, client.id, bucket, requestId, now);
      if (limited !== undefined) return limited;

      // RFC 7009: the answer is 200 whether or not the token was known, ours, or already dead.
      const ok = (): Response =>
        new Response(null, { status: 200, headers: { 'cache-control': 'no-store' } });
      if (req.tokenKind === undefined) return ok();
      const hash = await hashToken(req.token);
      const token = await storage.oauth.getToken(hash);
      if (token === undefined || token.clientRowId !== client.id) return ok();
      const device = await storage.tokens.get(token.deviceId);
      if (device === undefined) return ok();
      const revoked = await storage.oauth.revokeByToken(hash, client.id, now, {
        audit: { ...authRow(now, OAuthAudit.revoke, 'ok', device, requestId), targetId: device.id },
      });
      void revoked;
      return ok();
    }),
  );
}
