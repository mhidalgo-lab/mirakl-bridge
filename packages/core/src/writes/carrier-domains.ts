// SPDX-License-Identifier: Apache-2.0
// `MB_WRITE_CARRIER_DOMAINS` (ADR-0036): the domains a tracking page of `update_order_tracking` may be on.

export const CARRIER_DOMAINS_VARIABLE = 'MB_WRITE_CARRIER_DOMAINS';
const MAX_DOMAINS = 50;
/** Two labels or more, letters, digits and inner hyphens; the last one starts with a letter (so no IP address). */
const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The listed domains, lower-cased; none when the setting is absent or blank. Throws on anything else than a
 * comma-separated list of host names, so a typing mistake never turns the list off or widens it.
 */
export function parseCarrierDomains(text: string | undefined): readonly string[] {
  if (text === undefined || text.trim() === '') return [];
  const domains = text
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter((d) => d !== '');
  if (
    domains.length === 0 ||
    domains.length > MAX_DOMAINS ||
    domains.some((d) => d.length > 253 || !DOMAIN_RE.test(d))
  )
    throw new Error(
      `${CARRIER_DOMAINS_VARIABLE} must be a comma-separated list of 1 to ${MAX_DOMAINS} domain names such as carrier.example (no scheme, port, path or *; subdomains are included).`,
    );
  return [...new Set(domains)];
}
