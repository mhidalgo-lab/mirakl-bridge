// SPDX-License-Identifier: Apache-2.0
// Whether OAuth for MCP clients is served, and the owner's DCR switch (ADR-0023). Shared by the OAuth routes, the MCP
// endpoint (its WWW-Authenticate header) and the admin screens.
import type { Storage } from '@mirakl-bridge/storage';
import type { AppConfig } from '../deps.ts';

/** The `settings` row of the DCR switch: `on` or `off` (absent = off). */
export const DCR_SETTING_KEY = 'oauth.dcr';

/** OAuth is served when `MB_OAUTH` is not false and at least one sign-in provider is enabled. */
export function oauthServed(config: AppConfig): boolean {
  return (config.oauth?.enabled ?? false) && (config.identity?.providers.length ?? 0) > 0;
}

/** Whether DCR is switched on. A storage failure reads as off (fail closed). */
export async function dcrEnabled(storage: Storage): Promise<boolean> {
  try {
    return (await storage.settings.get(DCR_SETTING_KEY)) === 'on';
  } catch {
    return false;
  }
}

/** Audit actions of ADR-0023. */
export const OAuthAudit = {
  consent: 'oauth.consent',
  consentWrites: 'oauth.consent_writes',
  deny: 'oauth.deny',
  code: 'oauth.code',
  replay: 'oauth.replay',
  revoke: 'oauth.revoke',
  refresh: 'oauth.refresh',
  register: 'oauth.register',
  refused: 'oauth.refused',
  clientDisable: 'oauth.client.disable',
  clientEnable: 'oauth.client.enable',
  dcrSet: 'oauth.dcr.set',
} as const;
