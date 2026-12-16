// SPDX-License-Identifier: Apache-2.0
// Response headers of every panel page (ADR-0022). No `unsafe-inline`, no nonces: the pages carry no inline script or
// style at all, so the policy is the same for every page.

/** Content Security Policy of every HTML page of the panel. */
export const PANEL_CSP: string = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join('; ');

/** Browser features the panel never uses, switched off (found by the ZAP baseline scan). */
export const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()';

/**
 * Headers a panel page sets itself. `no-store` because pages carry CSRF tokens and one-time secrets. The referrer policy
 * is `same-origin`, not `no-referrer`: with `no-referrer` browsers send `Origin: null` on every form POST (Fetch
 * standard), which the server's Origin check rightly refuses, so no form would ever work. `same-origin` sends nothing to
 * other sites, which is what `no-referrer` is for.
 */
export function panelHeaders(): Record<string, string> {
  return {
    'Content-Security-Policy': PANEL_CSP,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': PERMISSIONS_POLICY,
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
}
