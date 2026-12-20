// SPDX-License-Identifier: Apache-2.0
// OAuth secrets (ADR-0023): authorization codes `mbc_`, access tokens `mbo_`, refresh tokens `mbr_` and DCR client
// secrets `mbs_`, each followed by 43 base64url characters (32 random bytes); stored only as their lower-case hex
// SHA-256 (`hashToken` of ../tokens.ts). A DCR client id is `dcr_` and 22 base64url characters (16 bytes).
import { type Random, webCryptoRandom } from '@mirakl-bridge/core';
import { hex, toBase64Url } from '../base64url.ts';

export type OAuthSecretKind = 'code' | 'access' | 'refresh' | 'client_secret';

export const OAUTH_SECRET_PREFIXES: Readonly<Record<OAuthSecretKind, string>> = Object.freeze({
  code: 'mbc_',
  access: 'mbo_',
  refresh: 'mbr_',
  client_secret: 'mbs_',
});

export const OAUTH_CODE_TTL_MS: number = 5 * 60_000;
export const OAUTH_ACCESS_TTL_MS: number = 60 * 60_000;
export const OAUTH_REFRESH_TTL_MS: number = 30 * 24 * 60 * 60_000;
export const OAUTH_DEVICE_TTL_MS: number = 90 * 24 * 60 * 60_000;
export const OAUTH_REFRESH_GRACE_MS: number = 30_000;
export const OAUTH_REQUEST_TTL_MS: number = 10 * 60_000;
export const MAX_DCR_CLIENTS = 500;
export const OAUTH_SCOPE = 'mirakl:read';
/** The scope of opt-in writes (ADR-0024): asked for by the client, granted only by a ticked box on the consent page. */
export const OAUTH_WRITE_SCOPE = 'mirakl:write';
export const OAUTH_SCOPES_SUPPORTED: readonly string[] = [OAUTH_SCOPE, OAUTH_WRITE_SCOPE];

const SECRET_PATTERN = /^(mbc_|mbo_|mbr_|mbs_)[A-Za-z0-9_-]{43}$/;
const DCR_CLIENT_ID_PATTERN = /^dcr_[A-Za-z0-9_-]{22}$/;
const KIND_OF_PREFIX: Readonly<Record<string, OAuthSecretKind>> = {
  mbc_: 'code',
  mbo_: 'access',
  mbr_: 'refresh',
  mbs_: 'client_secret',
};

export function newOAuthSecret(kind: OAuthSecretKind, random: Random = webCryptoRandom): string {
  return OAUTH_SECRET_PREFIXES[kind] + toBase64Url(random.bytes(32));
}

/** The kind of a well-formed OAuth secret; undefined for anything else (strict pattern, exact length). */
export function oauthSecretKind(text: string): OAuthSecretKind | undefined {
  if (text.length !== 47 || !SECRET_PATTERN.test(text)) return undefined;
  return KIND_OF_PREFIX[text.slice(0, 4)];
}

export function newDcrClientId(random: Random = webCryptoRandom): string {
  return `dcr_${toBase64Url(random.bytes(16))}`;
}

export const isDcrClientId = (text: string): boolean => DCR_CLIENT_ID_PATTERN.test(text);

/** The `hash` of an OAuth device row: the SHA-256 of 32 random bytes nobody keeps, so it can't be presented. */
export async function newDeviceHash(random: Random = webCryptoRandom): Promise<string> {
  const bytes = random.bytes(32) as Uint8Array<ArrayBuffer>;
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

/**
 * The scope a token carries: `mirakl:read`, plus `mirakl:write` only when the person allowed writes at consent (the
 * device row's `writes`). A requested scope never grants anything by itself; unknown ones are ignored (ADR-0023, 0024).
 */
export function grantedScope(_requested?: string, writes = false): string {
  return writes ? `${OAUTH_SCOPE} ${OAUTH_WRITE_SCOPE}` : OAUTH_SCOPE;
}

/** Whether a requested scope string names `mirakl:write` (syntax only: asking changes nothing by itself). */
export function requestsWrite(requested: string | undefined): boolean {
  return requested?.split(' ').includes(OAUTH_WRITE_SCOPE) === true;
}
