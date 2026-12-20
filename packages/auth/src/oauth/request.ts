// SPDX-License-Identifier: Apache-2.0
// Parsing of the OAuth endpoints' parameters (ADR-0023, RFC 6749, RFC 7009). Pure: no storage, no client lookup. Every
// parameter is read at most once (a repeated one is an error, RFC 6749 section 3.1) and every field has a size limit.
import { isCimdClientId } from './client-id.ts';
import { isValidCodeChallenge, isValidCodeVerifier } from './pkce.ts';
import { validateRedirectUri } from './redirect-uri.ts';
import { slugFromResource } from './resource.ts';
import {
  isDcrClientId,
  OAUTH_SCOPE,
  type OAuthSecretKind,
  oauthSecretKind,
  requestsWrite,
} from './tokens.ts';

export const MAX_STATE_LENGTH = 512;
export const MAX_SCOPE_LENGTH = 512;
export const MAX_RESOURCE_LENGTH = 2048;
export const MAX_CLIENT_ID_PARAM_LENGTH = 256;
export const MAX_AUTHORIZATION_HEADER_LENGTH = 1024;
export const MAX_REVOKED_TOKEN_LENGTH = 512;

type Param =
  | { readonly kind: 'absent' }
  | { readonly kind: 'duplicate' }
  | { readonly kind: 'value'; readonly value: string };

function param(params: URLSearchParams, name: string): Param {
  const all = params.getAll(name);
  if (all.length === 0) return { kind: 'absent' };
  if (all.length > 1) return { kind: 'duplicate' };
  return { kind: 'value', value: all[0] as string };
}

const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;
/** RFC 6749 appendix A.5: `state` is %x20-7E, so it may hold spaces. */
const STATE_CHARS = /^[\x20-\x7e]+$/;

// ---- /oauth/authorize ------------------------------------------------------------------------------------------

export interface AuthorizationRequest {
  readonly responseType: 'code';
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state?: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: 'S256';
  /** The resource identifier as sent; equal to `<origin>/w/<slug>/mcp`. */
  readonly resource: string;
  readonly slug: string;
  /** Always `mirakl:read`: the requested scope is read for syntax only. */
  readonly scope: string;
  /** The client asked for `mirakl:write` too. Only a ticked box on the consent page can grant it (ADR-0024). */
  readonly wantsWrite: boolean;
}

export type PageErrorReason =
  | 'missing_client_id'
  | 'invalid_client_id'
  | 'missing_redirect_uri'
  | 'invalid_redirect_uri'
  | 'duplicate_parameter';

export type RedirectErrorCode = 'invalid_request' | 'unsupported_response_type' | 'invalid_target';

export type AuthorizationParseResult =
  | { readonly ok: true; readonly value: AuthorizationRequest }
  | {
      /** Detected before the client and the redirect URI can be trusted: render an error page, never redirect. */
      readonly ok: false;
      readonly stage: 'page';
      readonly error: 'invalid_request';
      readonly reason: PageErrorReason;
    }
  | {
      /**
       * `clientId` and `redirectUri` are well formed, but only the caller can check them against the client's
       * registration; redirect to `redirectUri` with `error` and `state` only after it has.
       */
      readonly ok: false;
      readonly stage: 'redirect';
      readonly error: RedirectErrorCode;
      readonly errorDescription: string;
      readonly clientId: string;
      readonly redirectUri: string;
      readonly state?: string;
    };

export function parseAuthorizationRequest(
  params: URLSearchParams,
  options: { readonly origin: string; readonly testMode: boolean },
): AuthorizationParseResult {
  const page = (reason: PageErrorReason): AuthorizationParseResult => ({
    ok: false,
    stage: 'page',
    error: 'invalid_request',
    reason,
  });
  const cid = param(params, 'client_id');
  if (cid.kind === 'absent' || (cid.kind === 'value' && cid.value === '')) return page('missing_client_id');
  if (cid.kind === 'duplicate') return page('duplicate_parameter');
  const clientId = cid.value;
  if (
    clientId.length > MAX_CLIENT_ID_PARAM_LENGTH ||
    !(isDcrClientId(clientId) || isCimdClientId(clientId, { testMode: options.testMode }))
  ) {
    return page('invalid_client_id');
  }
  const ru = param(params, 'redirect_uri');
  if (ru.kind === 'absent' || (ru.kind === 'value' && ru.value === '')) return page('missing_redirect_uri');
  if (ru.kind === 'duplicate') return page('duplicate_parameter');
  const redirectUri = ru.value;
  if (!validateRedirectUri(redirectUri, { testMode: options.testMode }).ok)
    return page('invalid_redirect_uri');

  const st = param(params, 'state');
  const state =
    st.kind === 'value' && st.value.length <= MAX_STATE_LENGTH && STATE_CHARS.test(st.value)
      ? st.value
      : undefined;
  const fail = (error: RedirectErrorCode, errorDescription: string): AuthorizationParseResult => ({
    ok: false,
    stage: 'redirect',
    error,
    errorDescription,
    clientId,
    redirectUri,
    ...(state === undefined ? {} : { state }),
  });

  if (st.kind === 'duplicate') return fail('invalid_request', 'a parameter is repeated');
  if (st.kind === 'value' && state === undefined) return fail('invalid_request', 'state is not acceptable');
  for (const name of ['response_type', 'code_challenge', 'code_challenge_method', 'resource', 'scope']) {
    if (param(params, name).kind === 'duplicate') return fail('invalid_request', 'a parameter is repeated');
  }
  const rt = param(params, 'response_type');
  if (rt.kind === 'absent') return fail('invalid_request', 'response_type is required');
  if (rt.kind !== 'value' || rt.value !== 'code') {
    return fail('unsupported_response_type', 'only response_type=code is supported');
  }
  const cc = param(params, 'code_challenge');
  if (cc.kind !== 'value' || !isValidCodeChallenge(cc.value)) {
    return fail('invalid_request', 'a PKCE code_challenge (S256) is required');
  }
  const cm = param(params, 'code_challenge_method');
  if (cm.kind !== 'value' || cm.value !== 'S256') {
    return fail('invalid_request', 'code_challenge_method must be S256');
  }
  const rs = param(params, 'resource');
  if (rs.kind !== 'value' || rs.value.length > MAX_RESOURCE_LENGTH) {
    return fail('invalid_target', 'resource is required');
  }
  const slug = slugFromResource(options.origin, rs.value);
  if (slug === undefined)
    return fail('invalid_target', 'resource is not a workspace endpoint of this server');
  const sc = param(params, 'scope');
  if (sc.kind === 'value' && sc.value.length > MAX_SCOPE_LENGTH)
    return fail('invalid_request', 'scope is too long');
  return {
    ok: true,
    value: {
      responseType: 'code',
      clientId,
      redirectUri,
      ...(state === undefined ? {} : { state }),
      codeChallenge: cc.value,
      codeChallengeMethod: 'S256',
      resource: rs.value,
      slug,
      scope: OAUTH_SCOPE,
      wantsWrite: sc.kind === 'value' && requestsWrite(sc.value),
    },
  };
}

// ---- client authentication (token and revocation endpoints) ------------------------------------------------------

export type ClientAuthentication =
  | { readonly method: 'none'; readonly clientId: string }
  | {
      readonly method: 'client_secret_basic' | 'client_secret_post';
      readonly clientId: string;
      readonly clientSecret: string;
    };

export type TokenErrorCode =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'unsupported_grant_type';

export interface TokenParseFailure {
  readonly ok: false;
  readonly error: TokenErrorCode;
}

const fail = (error: TokenErrorCode): TokenParseFailure => ({ ok: false, error });

/** Decodes one `application/x-www-form-urlencoded` component (RFC 6749 section 2.3.1); undefined when malformed. */
function formDecode(text: string): string | undefined {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    return undefined;
  }
}

function parseBasic(header: string): { id: string; secret: string } | undefined {
  const m = /^basic +([A-Za-z0-9+/]+={0,2})$/i.exec(header);
  if (!m) return undefined;
  let decoded: string;
  try {
    const bin = atob(m[1] as string);
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return undefined;
  }
  const colon = decoded.indexOf(':');
  if (colon < 1) return undefined;
  const id = formDecode(decoded.slice(0, colon));
  const secret = formDecode(decoded.slice(colon + 1));
  if (id === undefined || secret === undefined) return undefined;
  return { id, secret };
}

const validClientIdParam = (id: string): boolean =>
  id.length > 0 && id.length <= MAX_CLIENT_ID_PARAM_LENGTH && PRINTABLE_ASCII.test(id);

/**
 * `none`: `client_id` in the body. `client_secret_basic`: an `Authorization: Basic` header of form-urlencoded id and
 * secret. `client_secret_post`: both in the body. A Basic header together with a body secret is `invalid_request`; a
 * body `client_id` beside Basic is tolerated only when it is the same.
 */
export function parseClientAuthentication(
  form: URLSearchParams,
  authorizationHeader: string | null,
): { readonly ok: true; readonly value: ClientAuthentication } | TokenParseFailure {
  const id = param(form, 'client_id');
  const secret = param(form, 'client_secret');
  if (id.kind === 'duplicate' || secret.kind === 'duplicate') return fail('invalid_request');
  if (authorizationHeader !== null) {
    if (authorizationHeader.length > MAX_AUTHORIZATION_HEADER_LENGTH) return fail('invalid_client');
    const basic = parseBasic(authorizationHeader);
    if (basic === undefined) return fail('invalid_client');
    if (secret.kind === 'value') return fail('invalid_request'); // two methods at once
    if (id.kind === 'value' && id.value !== basic.id) return fail('invalid_request');
    if (basic.secret === '' && validClientIdParam(basic.id)) {
      // `client_id:` with no secret: how some clients send "no authentication" (RFC 6749 section 2.3.1). It identifies
      // the client and nothing more; the caller accepts it only for a client registered with `none`.
      return { ok: true, value: { method: 'none', clientId: basic.id } };
    }
    if (!validClientIdParam(basic.id) || oauthSecretKind(basic.secret) !== 'client_secret') {
      return fail('invalid_client');
    }
    return {
      ok: true,
      value: { method: 'client_secret_basic', clientId: basic.id, clientSecret: basic.secret },
    };
  }
  if (id.kind !== 'value' || !validClientIdParam(id.value)) return fail('invalid_client');
  if (secret.kind === 'value') {
    if (oauthSecretKind(secret.value) !== 'client_secret') return fail('invalid_client');
    return {
      ok: true,
      value: { method: 'client_secret_post', clientId: id.value, clientSecret: secret.value },
    };
  }
  return { ok: true, value: { method: 'none', clientId: id.value } };
}

// ---- /oauth/token ----------------------------------------------------------------------------------------------

export interface AuthorizationCodeTokenRequest {
  readonly grantType: 'authorization_code';
  readonly code: string;
  readonly redirectUri: string;
  readonly codeVerifier: string;
  readonly resource?: string;
  readonly client: ClientAuthentication;
}

export interface RefreshTokenRequest {
  readonly grantType: 'refresh_token';
  readonly refreshToken: string;
  readonly resource?: string;
  readonly client: ClientAuthentication;
}

export type TokenRequest = AuthorizationCodeTokenRequest | RefreshTokenRequest;

type Field = { readonly ok: true; readonly value: string | undefined } | TokenParseFailure;

/** An optional or required single-valued field within a size limit. */
function field(form: URLSearchParams, name: string, required: boolean, max: number): Field {
  const p = param(form, name);
  if (p.kind === 'duplicate') return fail('invalid_request');
  if (p.kind === 'absent') return required ? fail('invalid_request') : { ok: true, value: undefined };
  if (p.value === '' || p.value.length > max) return fail('invalid_request');
  return { ok: true, value: p.value };
}

export function parseTokenRequest(
  form: URLSearchParams,
  authorizationHeader: string | null,
): { readonly ok: true; readonly value: TokenRequest } | TokenParseFailure {
  const auth = parseClientAuthentication(form, authorizationHeader);
  if (!auth.ok) return auth;
  const gt = param(form, 'grant_type');
  if (gt.kind !== 'value' || gt.value === '') return fail('invalid_request');
  const resource = field(form, 'resource', false, MAX_RESOURCE_LENGTH);
  if (!resource.ok) return resource;
  const optionalResource = resource.value === undefined ? {} : { resource: resource.value };
  if (gt.value === 'authorization_code') {
    const code = field(form, 'code', true, 64);
    if (!code.ok) return code;
    const redirectUri = field(form, 'redirect_uri', true, 512);
    if (!redirectUri.ok) return redirectUri;
    const verifier = field(form, 'code_verifier', true, 128);
    if (!verifier.ok) return verifier;
    if (oauthSecretKind(code.value as string) !== 'code') return fail('invalid_grant');
    if (!isValidCodeVerifier(verifier.value as string)) return fail('invalid_grant');
    return {
      ok: true,
      value: {
        grantType: 'authorization_code',
        code: code.value as string,
        redirectUri: redirectUri.value as string,
        codeVerifier: verifier.value as string,
        ...optionalResource,
        client: auth.value,
      },
    };
  }
  if (gt.value === 'refresh_token') {
    const rt = field(form, 'refresh_token', true, 64);
    if (!rt.ok) return rt;
    if (oauthSecretKind(rt.value as string) !== 'refresh') return fail('invalid_grant');
    return {
      ok: true,
      value: {
        grantType: 'refresh_token',
        refreshToken: rt.value as string,
        ...optionalResource,
        client: auth.value,
      },
    };
  }
  return fail('unsupported_grant_type');
}

// ---- /oauth/revoke -----------------------------------------------------------------------------------------------

export interface RevocationRequest {
  readonly token: string;
  /** The kind the token's shape says (`access` or `refresh`), if it has one of ours. */
  readonly tokenKind?: Extract<OAuthSecretKind, 'access' | 'refresh'>;
  /** The client's hint, if it is one of the two RFC 7009 values. */
  readonly hint?: 'access_token' | 'refresh_token';
  readonly client: ClientAuthentication;
}

export function parseRevocationRequest(
  form: URLSearchParams,
  authorizationHeader: string | null,
): { readonly ok: true; readonly value: RevocationRequest } | TokenParseFailure {
  const auth = parseClientAuthentication(form, authorizationHeader);
  if (!auth.ok) return auth;
  const token = field(form, 'token', true, MAX_REVOKED_TOKEN_LENGTH);
  if (!token.ok) return token;
  const hint = param(form, 'token_type_hint');
  if (hint.kind === 'duplicate') return fail('invalid_request');
  const kind = oauthSecretKind(token.value as string);
  return {
    ok: true,
    value: {
      token: token.value as string,
      ...(kind === 'access' || kind === 'refresh' ? { tokenKind: kind } : {}),
      ...(hint.kind === 'value' && (hint.value === 'access_token' || hint.value === 'refresh_token')
        ? { hint: hint.value }
        : {}),
      client: auth.value,
    },
  };
}
