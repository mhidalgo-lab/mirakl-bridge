// SPDX-License-Identifier: Apache-2.0
// Responses and body reading of the OAuth endpoints (ADR-0023): RFC 6749 error bodies in our own fixed words, CORS for the
// endpoints a browser-based client calls, capped body reads, and the redirect back to a client.

export type OAuthErrorCode =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'unauthorized_client'
  | 'unsupported_grant_type'
  | 'invalid_target'
  | 'invalid_redirect_uri'
  | 'invalid_client_metadata'
  | 'temporarily_unavailable';

/** Fixed text: nothing from a request, a stored value or an upstream ever reaches an error description. */
const DESCRIPTIONS: Readonly<Record<OAuthErrorCode, string>> = {
  invalid_request: 'The request is malformed or a parameter is missing, repeated or not acceptable.',
  invalid_client: 'Client authentication failed.',
  invalid_grant: 'The authorization code or refresh token is invalid, expired or already used.',
  unauthorized_client: 'This client is not allowed to use this grant.',
  unsupported_grant_type: 'Only the authorization_code and refresh_token grants are supported.',
  invalid_target: 'The resource is not the workspace the grant was issued for.',
  invalid_redirect_uri: 'A redirect URI is not acceptable.',
  invalid_client_metadata: 'The client metadata is not acceptable.',
  temporarily_unavailable: 'The server cannot take this request right now. Try again later.',
};

export interface OAuthErrorOptions {
  /** Basic authentication was attempted: RFC 6749 section 5.2 asks for 401 and a challenge. */
  readonly basic?: boolean;
  readonly retryAfterSeconds?: number;
  readonly description?: string;
}

export function oauthJson(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      pragma: 'no-cache',
      ...headers,
    },
  });
}

export function oauthError(
  error: OAuthErrorCode,
  options: OAuthErrorOptions & { readonly status?: number } = {},
): Response {
  const status = options.status ?? (error === 'invalid_client' && options.basic === true ? 401 : 400);
  const headers: Record<string, string> = {};
  if (status === 401 && options.basic === true) headers['www-authenticate'] = 'Basic realm="oauth"';
  if (options.retryAfterSeconds !== undefined) headers['retry-after'] = String(options.retryAfterSeconds);
  return oauthJson(status, { error, error_description: options.description ?? DESCRIPTIONS[error] }, headers);
}

export const rateLimited = (retryAfterSeconds: number): Response =>
  oauthError('temporarily_unavailable', {
    status: 429,
    retryAfterSeconds,
    description: 'Too many requests. Wait before trying again.',
  });

// ---- CORS ---------------------------------------------------------------------------------------------------------

/** Paths that answer CORS and skip the Origin check: browser-based clients call them from their own origin. */
export function isCorsPath(path: string): boolean {
  return (
    path === '/.well-known/oauth-authorization-server' ||
    path === '/oauth/token' ||
    path === '/oauth/revoke' ||
    path === '/oauth/register' ||
    /^\/\.well-known\/oauth-protected-resource\/w\/[^/]+\/mcp$/.test(path)
  );
}

export function withCors(res: Response): Response {
  const apply = (h: Headers) => {
    h.set('access-control-allow-origin', '*');
    h.set('access-control-expose-headers', 'retry-after, www-authenticate');
  };
  try {
    apply(res.headers);
    return res;
  } catch {
    const headers = new Headers(res.headers);
    apply(headers);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
}

export function preflight(methods: string): Response {
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': methods,
      'access-control-allow-headers': 'content-type, authorization',
      'access-control-max-age': '600',
    },
  });
}

// ---- bodies -------------------------------------------------------------------------------------------------------

/** The body as UTF-8 text, at most `max` bytes enforced while reading; undefined when it is longer or not UTF-8. */
export async function readCappedText(req: Request, max: number): Promise<string | undefined> {
  const declared = req.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > max) return undefined;
  if (req.body === null) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(all);
  } catch {
    return undefined;
  }
}

export const isFormType = (header: string | undefined): boolean =>
  /^application\/x-www-form-urlencoded\s*(?:;|$)/i.test(header ?? '');
export const isJsonType = (header: string | undefined): boolean =>
  /^application\/json\s*(?:;|$)/i.test(header ?? '');

// ---- redirects back to a client -------------------------------------------------------------------------------------

/** `redirectUri` with `params` added to its query, whatever it already holds and whatever its scheme (RFC 6749 3.1.2). */
export function withQuery(redirectUri: string, params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, v);
  const hash = redirectUri.indexOf('#'); // registered URIs have none; never put a query after a fragment
  const base = hash < 0 ? redirectUri : redirectUri.slice(0, hash);
  return `${base}${base.includes('?') ? '&' : '?'}${q.toString()}`;
}
