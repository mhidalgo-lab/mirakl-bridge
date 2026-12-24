// SPDX-License-Identifier: Apache-2.0
// What a sign-in proves (ADR-0039): when the person last authenticated, and how strongly. The server checks no password
// and no second factor itself: it assumes a single factor unless an operator requires `amr` or `acr` values.
import type { IdentityConfig } from './config.ts';
import type { VerifiedIdentity } from './types.ts';

/** `amr` and `acr` of verified token claims, in the shape of `VerifiedIdentity`; anything else is dropped. */
export function assuranceClaims(
  claims: Readonly<Record<string, unknown>>,
): Pick<VerifiedIdentity, 'amr' | 'acr'> {
  const { amr, acr } = claims;
  return {
    ...(Array.isArray(amr) ? { amr: amr.filter((v): v is string => typeof v === 'string') } : {}),
    ...(typeof acr === 'string' ? { acr } : {}),
  };
}

/**
 * Whether the sign-in carries the required values: one of `requireAmr` among its `amr`, and its `acr` among
 * `requireAcr`. A required claim that is missing fails.
 */
export function meetsAssurance(
  who: Pick<VerifiedIdentity, 'amr' | 'acr'>,
  required: Pick<IdentityConfig, 'requireAmr' | 'requireAcr'>,
): boolean {
  const { requireAmr, requireAcr } = required;
  if (requireAmr.length > 0 && !who.amr?.some((v) => requireAmr.includes(v))) return false;
  if (requireAcr.length > 0 && (who.acr === undefined || !requireAcr.includes(who.acr))) return false;
  return true;
}

/**
 * The `authenticatedAt` a new session gets. A time the provider states is used as it is. Without one, only GitHub and
 * Google count the sign-in as just made (weaker, documented), and neither does under `requireProof`. Everything else is
 * 0, which is never recent: a generic provider or Cloudflare Access may have reused an old login.
 */
export function sessionAuthTime(
  who: Pick<VerifiedIdentity, 'provider' | 'authenticatedAt'>,
  requireProof: boolean,
  now: number,
): number {
  if (who.authenticatedAt !== undefined && who.provider !== 'github') return who.authenticatedAt;
  return !requireProof && (who.provider === 'github' || who.provider === 'google') ? now : 0;
}

/** Boot warnings about settings that the enabled providers cannot satisfy. Names settings only. */
export function assuranceWarnings(config: IdentityConfig): string[] {
  const kinds = config.providers.map((p) => p.kind);
  if (kinds.length === 0) return [];
  const out: string[] = [];
  if (config.requireProvenReauth) {
    if (kinds.every((k) => k === 'github'))
      out.push(
        'MB_REAUTH_REQUIRE_PROOF is on and no enabled provider can prove a recent sign-in: sensitive actions are refused in the panel (use the command line or the admin API).',
      );
    else if (kinds.every((k) => k === 'github' || k === 'google'))
      out.push(
        'MB_REAUTH_REQUIRE_PROOF is on and only Google can prove a recent sign-in, and only when the Google project sends auth_time.',
      );
  }
  if ((config.requireAmr.length > 0 || config.requireAcr.length > 0) && kinds.includes('github'))
    out.push(
      'MB_LOGIN_REQUIRE_AMR or MB_LOGIN_REQUIRE_ACR is set: GitHub sends neither claim, so every GitHub sign-in is refused.',
    );
  return out;
}
