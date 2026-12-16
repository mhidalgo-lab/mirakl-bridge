// SPDX-License-Identifier: Apache-2.0
// GitHub sign-in (an OAuth app; GitHub is not an OpenID Connect provider for people). Authorization code + PKCE S256 +
// `state`. There is no ID token, so the identity is read from the API with the fresh access token, which is then
// dropped (never stored, never logged):
// - subject: the numeric user id (logins can be renamed and re-registered, ids can't);
// - email: the **primary** address, and only if GitHub marks it verified (`GET /user/emails`, scope `user:email`).
import type { Secret } from '@mirakl-bridge/core';
import { IdentityError } from './errors.ts';
import { asRecord, type IdentityHttp, idpJson } from './http.ts';
import {
  type AuthorizationRequest,
  type AuthorizationResult,
  canonicalEmail,
  type RedirectIdentityProvider,
  type VerifiedIdentity,
} from './types.ts';

export const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
export const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
export const GITHUB_API_URL = 'https://api.github.com';
export const GITHUB_HOSTS: readonly string[] = ['github.com', 'api.github.com'];
const API_VERSION = '2022-11-28';

export interface GitHubProviderOptions {
  readonly clientId: string;
  readonly clientSecret: Secret;
  readonly http: IdentityHttp;
}

export function createGitHubProvider(options: GitHubProviderOptions): RedirectIdentityProvider {
  const http = options.http;
  const api = (path: string, token: string) =>
    idpJson(
      http,
      `${GITHUB_API_URL}${path}`,
      {
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'user-agent': 'mirakl-bridge',
          'x-github-api-version': API_VERSION,
        },
      },
      'GitHub API',
    );

  return {
    kind: 'redirect',
    id: 'github',
    label: 'GitHub',

    async authorizationUrl(request: AuthorizationRequest): Promise<URL> {
      const url = new URL(GITHUB_AUTHORIZE_URL);
      url.searchParams.set('client_id', options.clientId);
      url.searchParams.set('redirect_uri', request.redirectUri);
      url.searchParams.set('scope', 'read:user user:email');
      url.searchParams.set('state', request.state);
      url.searchParams.set('code_challenge', request.codeChallenge);
      url.searchParams.set('code_challenge_method', 'S256');
      url.searchParams.set('allow_signup', 'false');
      return url;
    },

    async complete(result: AuthorizationResult): Promise<VerifiedIdentity> {
      const form = new URLSearchParams({
        client_id: options.clientId,
        client_secret: options.clientSecret.reveal(),
        code: result.code,
        redirect_uri: result.redirectUri,
        code_verifier: result.codeVerifier,
      });
      const res = await idpJson(
        http,
        GITHUB_TOKEN_URL,
        {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
          body: form.toString(),
        },
        'GitHub token endpoint',
      );
      if (res.status >= 500) throw new IdentityError('idp_unavailable', 'GitHub token endpoint failed');
      const body = asRecord(res.body);
      // GitHub answers OAuth errors with 200 and an `error` field.
      const token = body?.['access_token'];
      if (
        res.status !== 200 ||
        body === null ||
        typeof body['error'] === 'string' ||
        typeof token !== 'string'
      )
        throw new IdentityError('idp_error', 'GitHub refused the authorization code');

      const user = await api('/user', token);
      const u = asRecord(user.body);
      if (user.status !== 200 || u === null)
        throw new IdentityError('idp_unavailable', 'GitHub user lookup failed');
      const id = u['id'];
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
        throw new IdentityError('invalid_token', 'GitHub returned no user id');

      const emails = await api('/user/emails', token);
      if (emails.status !== 200 || !Array.isArray(emails.body))
        throw new IdentityError('email_missing', 'GitHub did not share the email addresses');
      const primary = emails.body.map(asRecord).find((e) => e !== null && e['primary'] === true);
      const email = canonicalEmail(primary?.['email']);
      if (email === null)
        throw new IdentityError('email_missing', 'the GitHub account has no usable primary email address');
      if (primary?.['verified'] !== true)
        throw new IdentityError('email_unverified', 'the primary GitHub email address is not verified');

      const name = typeof u['name'] === 'string' && u['name'].trim() !== '' ? u['name'] : u['login'];
      return Object.freeze({
        provider: 'github',
        subject: String(id),
        email,
        emailVerified: true,
        displayName: typeof name === 'string' ? name.trim().slice(0, 200) : null,
      } as const);
    },
  };
}
