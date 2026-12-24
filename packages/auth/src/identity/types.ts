// SPDX-License-Identifier: Apache-2.0
// The identity provider contract (ADR-0022).
import type { IdentityProviderId } from '@mirakl-bridge/storage';
import type { IdentityFailureReason } from './errors.ts';

export type { IdentityProviderId };

/** A fixed reason code: never a part of the token or of the answer. */
export type AccessTimeFailure =
  | IdentityFailureReason
  | 'status_2xx'
  | 'status_4xx'
  | 'status_5xx'
  | 'parse'
  | 'email_mismatch'
  | 'iat_missing'
  | 'iat_future';

/**
 * Who a provider vouches for. Only produced after every check passed: signature, issuer, audience, expiry, nonce
 * (OIDC), and a **verified** email address. `email` is lower-cased ASCII.
 */
export interface VerifiedIdentity {
  readonly provider: IdentityProviderId;
  /**
   * Stable subject at the provider: Google's `sub`, GitHub's numeric user id, `<issuer>|<sub>` for generic OIDC and
   * `<team>|<sub>` for Cloudflare Access (the issuer is part of the identity). Never the email or a GitHub login.
   */
  readonly subject: string;
  readonly email: string;
  readonly emailVerified: true;
  readonly displayName: string | null;
  /**
   * When the person last authenticated at the provider (epoch ms), when it says so: the ID token's `auth_time`, or the
   * login time of the Cloudflare Access session (`get-identity`, ADR-0039). Absent when the provider does not report it
   * (GitHub never, Google unless the project enables it).
   */
  readonly authenticatedAt?: number;
  /** Cloudflare Access only: why `get-identity` gave no login time, when it gave none. Safe to log. */
  readonly authTimeFailure?: AccessTimeFailure;
  /** `amr` of the ID token or assertion (RFC 8176), when the provider sends it. */
  readonly amr?: readonly string[];
  /** `acr` of the ID token or assertion, when the provider sends it. */
  readonly acr?: string;
}

/** What the sign-in route hands a redirect provider to build the authorization request. */
export interface AuthorizationRequest {
  /** Exact, pre-registered redirect URI (`<public URL>/auth/callback/<provider id>`). */
  readonly redirectUri: string;
  readonly state: string;
  readonly nonce: string;
  /** PKCE S256 challenge of the verifier kept in the sealed sign-in state. */
  readonly codeChallenge: string;
  /** Re-authentication: ask the provider to prompt for credentials again (OIDC `prompt=login`, `max_age=0`). */
  readonly reauth?: boolean;
}

/** What the callback route hands a redirect provider to finish the sign-in. */
export interface AuthorizationResult {
  readonly code: string;
  readonly redirectUri: string;
  readonly codeVerifier: string;
  readonly nonce: string;
  /** RFC 9207 `iss` callback parameter, when present. */
  readonly issuer?: string;
}

interface ProviderBase {
  readonly id: IdentityProviderId;
  /** Shown on the sign-in page. */
  readonly label: string;
}

/** Authorization code flow (Google, GitHub, generic OIDC). */
export interface RedirectIdentityProvider extends ProviderBase {
  readonly kind: 'redirect';
  authorizationUrl(request: AuthorizationRequest): Promise<URL>;
  complete(result: AuthorizationResult): Promise<VerifiedIdentity>;
}

/** Identity asserted by a header from a trusted proxy (Cloudflare Access). */
export interface HeaderIdentityProvider extends ProviderBase {
  readonly kind: 'header';
  verify(headers: Headers): Promise<VerifiedIdentity>;
}

export type IdentityProvider = RedirectIdentityProvider | HeaderIdentityProvider;

/**
 * An email address in the one form compared here: printable ASCII, one `@`, lower-cased; null otherwise. Non-ASCII
 * addresses are refused: case folding maps some of them onto ASCII ones (the Kelvin sign lower-cases to `k`), so an
 * account with such an address could claim another person's row.
 */
export function canonicalEmail(value: unknown): string | null {
  if (typeof value !== 'string' || !/^[\x21-\x3f\x41-\x7e]{1,64}@[\x21-\x3f\x41-\x7e]{1,255}$/.test(value))
    return null;
  return value.toLowerCase();
}
