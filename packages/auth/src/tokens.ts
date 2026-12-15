// SPDX-License-Identifier: Apache-2.0
// Access tokens (P2-05, ADR-0018): `mbd_`/`mba_` + 43 base64url characters (32 random bytes). Stored only as the
// lower-case hex SHA-256 of the whole string; looked up by that hash.
import { type Random, webCryptoRandom } from '@mirakl-bridge/core';
import type { TokenKind, TokenRecord } from '@mirakl-bridge/storage';
import { hex, toBase64Url } from './base64url.ts';

export const DEVICE_TOKEN_PREFIX: string = 'mbd_';
export const ADMIN_TOKEN_PREFIX: string = 'mba_';
export const DEFAULT_DEVICE_TOKEN_TTL_MS: number = 90 * 24 * 60 * 60 * 1000;
export const MAX_LIVE_DEVICE_TOKENS_PER_USER: number = 10;

const TOKEN_LENGTH: number = 4 + 43;
const TOKEN_PATTERN = /^(mbd_|mba_)[A-Za-z0-9_-]{43}$/;

export function newToken(kind: TokenKind, random: Random = webCryptoRandom): string {
  return (kind === 'device' ? DEVICE_TOKEN_PREFIX : ADMIN_TOKEN_PREFIX) + toBase64Url(random.bytes(32));
}

export function tokenKind(text: string): TokenKind | undefined {
  if (text.length !== TOKEN_LENGTH || !TOKEN_PATTERN.test(text)) return undefined;
  return text.startsWith(DEVICE_TOKEN_PREFIX) ? 'device' : 'admin';
}

/** Lower-case hex SHA-256 of the whole token string. */
export async function hashToken(token: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))));
}

const MAX_HEADER_LENGTH = 512;
const BEARER_PATTERN = /^bearer ([A-Za-z0-9._~+/=-]{1,256})$/i;

/** The token of an `Authorization: Bearer <token>` header; undefined for anything else. */
export function bearerToken(authorizationHeader: string | null): string | undefined {
  if (authorizationHeader === null || authorizationHeader.length > MAX_HEADER_LENGTH) return undefined;
  return BEARER_PATTERN.exec(authorizationHeader)?.[1];
}

export function isLive(record: TokenRecord, now: number): boolean {
  if (record.revokedAt !== undefined) return false;
  if (record.expiresAt !== undefined && record.expiresAt <= now) return false;
  return true;
}

/** Constant-time comparison of two strings of equal length; unequal lengths answer false at once (lengths are public). */
export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
