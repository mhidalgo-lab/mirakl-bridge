// SPDX-License-Identifier: Apache-2.0
// The `Authorization` header of a connection (docs/RESEARCH.md §2). The secret is read from its `Secret` here and
// nowhere else. OAuth 2.0 client credentials are exchanged for a bearer token at the authentication server; the token
// is kept in the host's token cache (keyed by credential, never shared between connections) until shortly before it
// expires. Only completed tokens are cached: an in-flight exchange is never shared between calls (L-096).
import type { ToolContext } from '../context.ts';
import { ErrorCode, MbError } from '../errors.ts';
import { readCapped, readJsonPrefix, throwIfStopped, timeLimitError } from '../http/read.ts';
import { noRedirects } from '../outbound.ts';
import { recordedFetch } from '../telemetry/record.ts';
import { USER_AGENT } from '../version.ts';
import type { Connection } from './connection.ts';
import { trimTrailingSlashes } from './endpoints.ts';

/** Renew this long before the token says it expires. */
export const TOKEN_EXPIRY_MARGIN_MS = 60_000;
const TOKEN_RESPONSE_BYTES = 65_536;
/** Shortest lifetime we cache; a shorter one is used for this call only. */
const MIN_CACHE_MS = 5_000;
/** The operation code token exchanges carry at the shared gate. */
export const AUTH_OPERATION = 'AUTH';

/** The token endpoint a connection uses: the configured one, or the loopback test endpoint's `/oauth/token`. */
export function tokenEndpoint(ctx: ToolContext, conn: Connection): string | undefined {
  if (conn.auth.kind !== 'oauth2') return undefined;
  return ctx.endpointOverride === undefined
    ? conn.auth.tokenUrl
    : `${trimTrailingSlashes(ctx.endpointOverride)}/oauth/token`;
}

/**
 * A digest of the credential (its secret included) and `parts`, as hex: the query cache's key (ADR-0025). A replaced or
 * different key never reads what another one was answered, and the digest reveals nothing.
 */
export async function credentialDigest(conn: Connection, parts: readonly string[]): Promise<string> {
  const material =
    conn.auth.kind === 'oauth2'
      ? [conn.auth.kind, conn.auth.clientId, conn.auth.tokenUrl, conn.auth.clientSecret.reveal()]
      : [conn.auth.kind, conn.auth.secret.reveal()];
  const bytes = new TextEncoder().encode(JSON.stringify([material, parts]));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Forgets a cached token (after a 401, so the next call exchanges again). */
export function forgetToken(ctx: ToolContext, conn: Connection): void {
  ctx.services.tokenCache.delete(conn.credentialId);
}

async function exchange(ctx: ToolContext, conn: Connection): Promise<{ token: string; ttlMs: number }> {
  if (conn.auth.kind !== 'oauth2') throw new Error('exchange() called for a non-OAuth connection');
  const url = tokenEndpoint(ctx, conn) as string;
  throwIfStopped(ctx.signal);
  // Exchanges are upstream requests too: paced and counted by the shared gate like any other (operation code AUTH).
  const release = await ctx.services.upstreamGate?.enter(
    conn.credentialId,
    AUTH_OPERATION,
    ctx.callerKey,
    ctx.signal,
  );
  try {
    return await exchangeOnce(ctx, conn, url);
  } finally {
    await release?.();
  }
}

async function exchangeOnce(
  ctx: ToolContext,
  conn: Connection,
  url: string,
): Promise<{ token: string; ttlMs: number }> {
  if (conn.auth.kind !== 'oauth2') throw new Error('exchange() called for a non-OAuth connection');
  throwIfStopped(ctx.signal);
  ctx.budget.spend(1, 'the OAuth token exchange');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ctx.limits.requestTimeoutMs);
  const signal =
    ctx.signal === undefined ? controller.signal : AbortSignal.any([controller.signal, ctx.signal]);
  let res: Response;
  try {
    res = await recordedFetch(
      noRedirects(ctx.services.fetch),
      ctx,
      AUTH_OPERATION,
    )(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: conn.auth.clientId,
        client_secret: conn.auth.clientSecret.reveal(),
      }).toString(),
      signal,
    });
  } catch {
    if (ctx.signal?.aborted) throw timeLimitError();
    throw controller.signal.aborted
      ? new MbError(ErrorCode.UpstreamTimeout, 'The Mirakl authentication server did not answer in time.', {
          hint: 'Try again shortly.',
        })
      : new MbError(ErrorCode.UpstreamUnavailable, 'Could not reach the Mirakl authentication server.', {
          hint: 'Network problem between this server and the authentication server. Try again shortly.',
        });
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    await readJsonPrefix(res);
    throw new MbError(
      ErrorCode.UpstreamAuth,
      'The Mirakl authentication server refused the client credentials.',
      {
        hint: `Check MB_OAUTH_CLIENT_ID, MB_OAUTH_CLIENT_SECRET and the token URL of connection "${conn.name}" (production and test clients use different authentication hosts). Run whoami.`,
        details: { connection: conn.name, status: res.status },
        localDetails: true,
      },
    );
  }
  if (res.status < 200 || res.status >= 300) {
    await readJsonPrefix(res);
    throw new MbError(
      res.status >= 500 ? ErrorCode.UpstreamUnavailable : ErrorCode.UpstreamError,
      `The Mirakl authentication server answered HTTP ${res.status}.`,
      { hint: 'Try again shortly.', details: { status: res.status }, localDetails: true },
    );
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(new TextDecoder().decode(await readCapped(res, TOKEN_RESPONSE_BYTES))) as Record<
      string,
      unknown
    >;
  } catch (error) {
    if (error instanceof MbError) throw error;
    throw new MbError(
      ErrorCode.UpstreamError,
      'The Mirakl authentication server returned an unreadable answer.',
    );
  }
  const token = body['access_token'];
  const expiresIn = body['expires_in'];
  if (typeof token !== 'string' || token === '' || token.length > 8_192 || /\s/.test(token)) {
    throw new MbError(
      ErrorCode.UpstreamError,
      'The Mirakl authentication server returned no usable access token.',
    );
  }
  const seconds = typeof expiresIn === 'number' && Number.isFinite(expiresIn) ? expiresIn : 300;
  return { token, ttlMs: Math.max(0, seconds * 1000 - TOKEN_EXPIRY_MARGIN_MS) };
}

/** The `Authorization` header value for one request. */
export async function authorization(ctx: ToolContext, conn: Connection): Promise<string> {
  switch (conn.auth.kind) {
    case 'api-key':
      return conn.auth.secret.reveal();
    case 'bearer':
      return `Bearer ${conn.auth.secret.reveal()}`;
    case 'oauth2': {
      const cached = ctx.services.tokenCache.get(conn.credentialId);
      if (cached !== undefined) return `Bearer ${cached}`;
      const { token, ttlMs } = await exchange(ctx, conn);
      if (ttlMs >= MIN_CACHE_MS) ctx.services.tokenCache.set(conn.credentialId, token, ttlMs);
      return `Bearer ${token}`;
    }
  }
}
