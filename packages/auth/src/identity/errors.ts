// SPDX-License-Identifier: Apache-2.0
// Identity errors (ADR-0022). Codes are stable (logs, tests); messages never contain tokens, codes, client secrets or
// identity-provider response bodies, and never reach a browser: the panel shows one page for every sign-in refusal.

export type IdentityErrorCode =
  /** The provider could not be reached, timed out, or answered something unusable (bad metadata, non-JSON, 5xx). */
  | 'idp_unavailable'
  /** The provider refused (the callback carried `error=...`, or the token endpoint answered an OAuth error). */
  | 'idp_error'
  /** The callback lacks `code`/`state`, or carries values of the wrong shape. */
  | 'invalid_callback'
  /** No usable sign-in state: missing, expired, tampered, or `state` differs. */
  | 'unknown_state'
  /** RFC 9207: the callback's `iss` is not the expected issuer, or a required `iss` is missing. */
  | 'issuer_mismatch'
  /** Signature, algorithm, structure or a required claim is wrong. */
  | 'invalid_token'
  | 'token_expired'
  | 'wrong_issuer'
  | 'wrong_audience'
  | 'nonce_mismatch'
  /** The Cloudflare Access assertion header is absent. */
  | 'missing_assertion'
  | 'email_missing'
  | 'email_unverified'
  /** Google hosted-domain restriction: the `hd` claim is missing or another domain. */
  | 'hd_mismatch'
  /** Re-authentication: the sign-in is for a different person than the session being re-authenticated. */
  | 'reauth_mismatch'
  /** Re-authentication: the provider reports the person authenticated too long ago. */
  | 'reauth_stale';

/** Why a call to a provider did not answer, as a fixed word that is safe to log. */
export type IdentityFailureReason = 'blocked' | 'unreachable' | 'timeout' | 'redirect' | 'too_large';

export class IdentityError extends Error {
  readonly code: IdentityErrorCode;
  readonly reason?: IdentityFailureReason;
  constructor(code: IdentityErrorCode, message: string, reason?: IdentityFailureReason) {
    super(message);
    this.name = 'IdentityError';
    this.code = code;
    if (reason !== undefined) this.reason = reason;
  }
}

export function isIdentityError(error: unknown): error is IdentityError {
  return error instanceof IdentityError;
}

/** A configuration variable is missing or invalid (boot error; names the variable, never its value). */
export class IdentityConfigError extends Error {
  readonly variable: string;
  constructor(variable: string, message: string) {
    super(message);
    this.name = 'IdentityConfigError';
    this.variable = variable;
  }
}
