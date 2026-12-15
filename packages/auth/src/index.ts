// SPDX-License-Identifier: Apache-2.0
// P2-03 (sealing, rotation), P2-05 (tokens), P2-04 (resolver).
export { credentialAad } from './aad.ts';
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
