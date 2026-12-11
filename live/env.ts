// SPDX-License-Identifier: Apache-2.0
// The live suite's and the instance spike's own settings (MB_LIVE_*): an instance the person running them may read.
// They are separate from the server's MB_* settings so a developer's server configuration never leaks into a live run.
// Nothing read with these settings may be committed: results stay on the machine (docs/dev/testing.md).
import {
  type Connection,
  type ConnectionAuth,
  DEFAULT_TOKEN_URL,
  makeConnection,
  normaliseApiBase,
  ROLES,
  type Role,
  Secret,
} from '../packages/core/src/index.ts';

type Env = Readonly<Record<string, string | undefined>>;

/** A trimmed setting, or undefined when unset or blank (CI passes unset variables as empty strings). */
export function setting(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

export interface LiveSettings {
  readonly connection: Connection;
  /** An order id expected to exist on the instance, when the runner names one. */
  readonly knownOrderId: string | undefined;
}

/** One credential: MB_LIVE_API_KEY, MB_LIVE_TOKEN, or MB_LIVE_OAUTH_CLIENT_ID + MB_LIVE_OAUTH_CLIENT_SECRET. */
function authFrom(env: Env): { auth: ConnectionAuth; role: Role } | undefined {
  const apiKey = setting(env, 'MB_LIVE_API_KEY');
  const token = setting(env, 'MB_LIVE_TOKEN');
  const clientId = setting(env, 'MB_LIVE_OAUTH_CLIENT_ID');
  const clientSecret = setting(env, 'MB_LIVE_OAUTH_CLIENT_SECRET');
  if (apiKey) return { auth: { kind: 'api-key', secret: new Secret(apiKey) }, role: 'seller' };
  if (token) return { auth: { kind: 'bearer', secret: new Secret(token) }, role: 'operator' };
  if (clientId && clientSecret)
    return {
      auth: {
        kind: 'oauth2',
        clientId,
        clientSecret: new Secret(clientSecret),
        tokenUrl: setting(env, 'MB_LIVE_OAUTH_TOKEN_URL') ?? DEFAULT_TOKEN_URL,
      },
      role: 'operator',
    };
  return undefined;
}

export function liveSettings(env: Env = process.env): LiveSettings | undefined {
  const url = setting(env, 'MB_LIVE_URL');
  const credential = authFrom(env);
  if (!url || !credential) return undefined;
  const role = (setting(env, 'MB_LIVE_ROLE') ?? credential.role) as Role;
  if (!ROLES.includes(role)) throw new Error(`MB_LIVE_ROLE must be one of ${ROLES.join(', ')}.`);
  const shopId = setting(env, 'MB_LIVE_SHOP_ID');
  return {
    connection: makeConnection({
      name: 'live',
      apiBase: normaliseApiBase(url),
      role,
      auth: credential.auth,
      ...(shopId === undefined ? {} : { shopId: Number(shopId) }),
    }),
    knownOrderId: setting(env, 'MB_LIVE_ORDER_ID'),
  };
}
