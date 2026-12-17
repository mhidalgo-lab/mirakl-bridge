// SPDX-License-Identifier: Apache-2.0
// PKCE (RFC 7636), method S256 only.
import { toBase64Url } from '../base64url.ts';

const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

export const isValidCodeVerifier = (text: string): boolean => VERIFIER.test(text);

/** An S256 challenge: the base64url of a SHA-256, exactly 43 characters. */
export const isValidCodeChallenge = (text: string): boolean => CHALLENGE.test(text);

/** Whether BASE64URL(SHA256(verifier)) equals the challenge, compared in constant time. */
export async function verifyPkceS256(verifier: string, challenge: string): Promise<boolean> {
  if (!isValidCodeVerifier(verifier) || !isValidCodeChallenge(challenge)) return false;
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier) as Uint8Array<ArrayBuffer>),
  );
  const computed = toBase64Url(digest);
  let diff = 0;
  for (let i = 0; i < challenge.length; i++) diff |= computed.charCodeAt(i) ^ challenge.charCodeAt(i);
  return diff === 0;
}
