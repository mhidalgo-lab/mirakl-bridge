// SPDX-License-Identifier: Apache-2.0
// The live suite's own settings (MB_LIVE_*): a test instance the person running the suite may read. They are
// separate from the server's MB_* settings so a developer's server configuration never leaks into a live run.
import {
  type Connection,
  makeConnection,
  normaliseApiBase,
  ROLES,
  type Role,
  Secret,
} from '../packages/core/src/index.ts';

/** A trimmed setting, or undefined when unset or blank (CI passes unset variables as empty strings). */
function setting(env: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

export interface LiveSettings {
  readonly connection: Connection;
  /** An order id expected to exist on the instance, when the runner names one. */
  readonly knownOrderId: string | undefined;
}

export function liveSettings(
  env: Readonly<Record<string, string | undefined>> = process.env,
): LiveSettings | undefined {
  const url = setting(env, 'MB_LIVE_URL');
  const apiKey = setting(env, 'MB_LIVE_API_KEY');
  if (!url || !apiKey) return undefined;
  const role = (setting(env, 'MB_LIVE_ROLE') ?? 'seller') as Role;
  if (!ROLES.includes(role)) throw new Error(`MB_LIVE_ROLE must be one of ${ROLES.join(', ')}.`);
  return {
    connection: makeConnection({
      name: 'live',
      apiBase: normaliseApiBase(url),
      role,
      auth: { kind: 'api-key', secret: new Secret(apiKey) },
    }),
    knownOrderId: setting(env, 'MB_LIVE_ORDER_ID'),
  };
}
