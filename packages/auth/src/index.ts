// SPDX-License-Identifier: Apache-2.0
// P2-03 (sealing, rotation), P2-05 (tokens), P2-04 (resolver).
export { credentialAad } from './aad.ts';
// Identity, sign-in state and sessions (P4-01, P4-02, ADR-0022).
export {
  createCloudflareAccessProvider,
  isAccessAudience,
  normalizeAccessTeam,
} from './identity/cf-access.ts';
export {
  createIdentityRuntime,
  DEFAULT_OIDC_SCOPES,
  DEFAULT_SESSION_IDLE_MINUTES,
  DEFAULT_SESSION_MAX_HOURS,
  IDENTITY_ENV_KEYS,
  type IdentityConfig,
  type IdentityEnv,
  type IdentityRuntime,
  type ProviderSettings,
  parseIdentityConfig,
  providerHosts,
} from './identity/config.ts';
export {
  IdentityConfigError,
  IdentityError,
  type IdentityErrorCode,
  isIdentityError,
} from './identity/errors.ts';
export { createGitHubProvider } from './identity/github.ts';
export { createGoogleProvider } from './identity/google.ts';
export {
  createIdentityHttp,
  IDP_MAX_RESPONSE_BYTES,
  IDP_TIMEOUT_MS,
  type IdentityHttp,
  type IdentityHttpOptions,
  idpJson,
} from './identity/http.ts';
export { ASYMMETRIC_ALGORITHMS, CLOCK_SKEW_SECONDS, verifyJwt } from './identity/jwt.ts';
export { createOidcProvider } from './identity/oidc.ts';
export {
  emailDomain,
  type RefusalReason,
  resolveSignIn,
  type SignInContext,
  type SignInOutcome,
  type SignInPolicy,
  sanitizeName,
} from './identity/policy.ts';
export {
  cookieNameFor,
  csrfMatches,
  csrfTokenFor,
  INSECURE_SESSION_COOKIE,
  type IssuedSession,
  isRecentAuth,
  issueSession,
  loadSession,
  MAX_SESSIONS_PER_USER,
  parseSessionCookie,
  RECENT_AUTH_WINDOW_MS,
  SESSION_COOKIE,
  type SessionFailure,
  type SessionLimits,
  type SessionLookup,
} from './identity/session.ts';
export {
  openState,
  SIGNIN_STATE_INFO,
  SIGNIN_STATE_TTL_MS,
  type StatePurpose,
  sealState,
} from './identity/signin-state.ts';
export {
  type AuthorizationRequest,
  type AuthorizationResult,
  canonicalEmail,
  type HeaderIdentityProvider,
  type IdentityProvider,
  type IdentityProviderId,
  type RedirectIdentityProvider,
  type VerifiedIdentity,
} from './identity/types.ts';
export {
  generateMasterKey,
  KeyError,
  type KeyErrorCode,
  type Keyring,
  loadKeyring,
  parseMasterKey,
} from './keyring.ts';
export {
  connectionNameFor,
  effectiveGroups,
  passThroughSecret,
  type ResolvedAccess,
  ResolveError,
  type ResolveErrorCode,
  type ResolveOptions,
  resolveAccess,
} from './resolver.ts';
export {
  ROTATION_STATUS_KEY,
  type RotateFailure,
  type RotateOptions,
  type RotateResult,
  type RotationStatus,
  rotateCredentials,
} from './rotate.ts';
export { rewrap, rewrapBetween, seal, sealedVersion, unseal } from './seal.ts';
export {
  ADMIN_TOKEN_PREFIX,
  bearerToken,
  DEFAULT_DEVICE_TOKEN_TTL_MS,
  DEVICE_TOKEN_PREFIX,
  hashToken,
  isLive,
  MAX_LIVE_DEVICE_TOKENS_PER_USER,
  newToken,
  timingSafeEqualHex,
  tokenKind,
} from './tokens.ts';
