// SPDX-License-Identifier: Apache-2.0
// Client authentication of the token and revocation endpoints (RFC 6749 2.3, ADR-0023).
import { type ClientAuthentication, hashToken, timingSafeEqualHex } from '@mirakl-bridge/auth';
import type { OAuthClientRecord } from '@mirakl-bridge/storage';
import type { OAuthKit } from './context.ts';

/**
 * The client a request authenticated as, or undefined. A disabled client, an unknown one, a method that is not the
 * one it registered with and a wrong secret are all the same answer. DCR clients stay usable while DCR is off: devices
 * already made keep working (no new code can be issued to them).
 */
export async function authenticateClient(
  kit: OAuthKit,
  auth: ClientAuthentication,
): Promise<OAuthClientRecord | undefined> {
  const row = await kit.deps.storage.oauth.clients.byClientId(auth.clientId);
  // The secret is hashed whether or not the client exists, so the time does not tell.
  const presented = auth.method === 'none' ? undefined : await hashToken(auth.clientSecret);
  if (row === undefined || row.disabledAt !== undefined) return undefined;
  if (row.authMethod !== auth.method) return undefined;
  if (presented !== undefined) {
    if (row.secretHash === undefined || !timingSafeEqualHex(presented, row.secretHash)) return undefined;
  }
  return row;
}
