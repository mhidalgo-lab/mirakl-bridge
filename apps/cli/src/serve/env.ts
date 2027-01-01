// SPDX-License-Identifier: Apache-2.0
// The environment of `serve` and of the local `admin` commands (ADR-0018). The names are a public contract. Unknown
// MB_* names fail like they do for stdio, but this set is separate from stdio's: a stdio-only name (MB_URL, MB_API_KEY…)
// is unknown here, because a team server never takes a credential from its environment.
import {
  IDENTITY_ENV_KEYS,
  type IdentityConfig,
  IdentityConfigError,
  parseClientHostPatterns,
  parseIdentityConfig,
} from '@mirakl-bridge/auth';
import {
  DEFAULT_CONCURRENCY,
  MAX_CONCURRENCY,
  parseCarrierDomains,
  TELEMETRY_ENV_KEYS,
  type TelemetrySettings,
} from '@mirakl-bridge/core';
import {
  type AppConfig,
  DEFAULT_WRITE_LIMIT_DEPLOYMENT,
  DEFAULT_WRITE_LIMIT_GRANT,
  DEFAULT_WRITE_PRICE_CHANGE_PCT,
  type OAuthConfig,
  type WritesConfig,
} from '@mirakl-bridge/http-app';
import {
  backofficeLinksFrom,
  ConfigError,
  checkKnownEnv,
  type Env,
  endpointOverrideFrom,
  flag,
  int,
  limitsFrom,
  list,
  oneOf,
  present,
  telemetryFrom,
} from '../config.ts';
import { type Cidr, parseTrustedProxies } from './client-address.ts';

/** Names `serve` reads. */
export const SERVE_ENV_KEYS = [
  'MB_DATABASE',
  'MB_MASTER_KEY',
  'MB_MASTER_KEY_PREVIOUS',
  'MB_PUBLIC_URL',
  'MB_LISTEN',
  'MB_ALLOWED_INSTANCE_DOMAINS',
  'MB_ALLOW_PRIVATE_ADDRESSES',
  'MB_TRUSTED_PROXIES',
  'MB_AUDIT_RETENTION_DAYS',
  // Audit rows also as log lines (ADR-0040).
  'MB_AUDIT_LOG',
  'MB_PASS_THROUGH',
  'MB_TEST_MODE',
  'MB_TEST_ENDPOINT',
  'MB_CALL_BUDGET',
  'MB_CONCURRENCY',
  'MB_CACHE',
  'MB_LIMITS_DEFAULT_ROWS',
  'MB_LIMITS_MAX_ROWS',
  'MB_LIMITS_RESPONSE_BYTES',
  'MB_LIMITS_TIMEOUT_MS',
  'MB_LOG_LEVEL',
  ...IDENTITY_ENV_KEYS,
  // OAuth for MCP clients (ADR-0023).
  'MB_OAUTH',
  'MB_OAUTH_CLIENT_HOSTS',
  // The public tool catalogue (ADR-0032).
  'MB_PUBLIC_CATALOGUE',
  // Back-office links in results (ADR-0026).
  'MB_BACKOFFICE_LINKS',
  // Opt-in writes (ADR-0024).
  'MB_WRITES',
  'MB_WRITES_EXPERIMENTAL',
  'MB_WRITE_LIMIT_GRANT',
  'MB_WRITE_LIMIT_DEPLOYMENT',
  'MB_WRITE_PRICE_CHANGE_PCT',
  'MB_WRITE_CARRIER_DOMAINS',
  // MCP Apps views (ADR-0033).
  'MB_VIEWS',
  // Output schemas in tools/list (ADR-0042).
  'MB_OUTPUT_SCHEMAS',
  // Self-monitoring (ADR-0029).
  ...TELEMETRY_ENV_KEYS,
  // MCP Tasks (ADR-0030, experimental).
  'MB_TASKS',
] as const;

/** Names the `admin` commands read: serve's (local mode opens the same database) and the remote target. */
export const ADMIN_ENV_KEYS = [
  ...SERVE_ENV_KEYS,
  'MB_ADMIN_URL',
  'MB_ADMIN_TOKEN',
  'MB_TARGET_MASTER_KEY',
] as const;

export const DEFAULT_LISTEN = '127.0.0.1:8787';
/** Public URL assumed by local admin commands, which never serve a request from outside. */
export const LOCAL_PUBLIC_URL = 'http://127.0.0.1:8787';

export interface ServeConfig {
  readonly database: string;
  readonly masterKey: string | undefined;
  readonly masterKeyPrevious: string | undefined;
  readonly listen: { readonly host: string; readonly port: number };
  readonly app: AppConfig;
  /** Self-monitoring (ADR-0029): absent when off. */
  readonly telemetry?: TelemetrySettings;
  readonly endpointOverride: string | undefined;
  /** `MB_AUDIT_LOG` (default false): every audit row also goes to standard error as a line (ADR-0040). */
  readonly auditLog: boolean;
  /** `MB_TASKS` (default false): offer MCP Tasks (ADR-0030, experimental). */
  readonly tasks: boolean;
  /** Reverse proxies whose X-Forwarded-For is believed (MB_TRUSTED_PROXIES). Empty: the socket address only. */
  readonly trustedProxies: readonly Cidr[];
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
}

/** Exactly `localhost`, 127.0.0.0/8 and ::1: where a bearer token may travel over plain http. Not `*.localhost`. */
export function isStrictLoopbackHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h);
}

export function isLoopbackHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h);
}

/** `host:port`, `[v6]:port`, `:port` or a bare port. */
export function parseListen(value: string): { host: string; port: number } {
  const m = /^(?:(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]*):)?(\d{1,5})$/.exec(value.trim());
  const port = m ? Number(m[2]) : 0;
  if (!m || port > 65_535)
    throw new ConfigError('MB_LISTEN must be host:port, for example 127.0.0.1:8787 or 0.0.0.0:8787.');
  const host = (m[1] ?? '127.0.0.1').replace(/^\[|\]$/g, '');
  return { host: host === '' ? '127.0.0.1' : host, port };
}

/** The origin clients use. Validated here so the message names the setting; the app checks it again. */
export function parsePublicUrlSetting(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new ConfigError('MB_PUBLIC_URL must be an absolute URL such as https://mirakl-bridge.example.com.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new ConfigError('MB_PUBLIC_URL must start with https:// (or http:// for local testing).');
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '')
    throw new ConfigError('MB_PUBLIC_URL must not contain credentials, a query or a fragment.');
  if (url.pathname !== '/')
    throw new ConfigError(
      'MB_PUBLIC_URL must be an origin without a path (the server answers at /w/<slug>/mcp).',
    );
  return url.origin;
}

export interface ParseOptions {
  /** `serve` requires MB_PUBLIC_URL and MB_MASTER_KEY; local admin commands are lenient about the URL. */
  readonly mode: 'serve' | 'admin';
  readonly knownKeys?: readonly string[];
}

const DEFAULT_RATE_LIMITS = {
  perUserPerMinute: 300,
  perDevicePerMinute: 120,
  perAdminPerMinute: 120,
  authFailuresPerMinute: 30,
};

/** The sign-in settings (ADR-0022); a half-configured provider fails with the name of the missing setting. */
function identityFrom(env: Env, testMode: boolean): IdentityConfig {
  try {
    return parseIdentityConfig(env, { testMode });
  } catch (error) {
    if (error instanceof IdentityConfigError) throw new ConfigError(error.message);
    throw error;
  }
}

/** OAuth for MCP clients (ADR-0023): off unless MB_OAUTH=true, and served only when sign-in is configured too. */
function oauthFrom(env: Env): OAuthConfig {
  try {
    return {
      enabled: flag('MB_OAUTH', env['MB_OAUTH']),
      clientHosts: parseClientHostPatterns(env['MB_OAUTH_CLIENT_HOSTS']),
    };
  } catch (error) {
    if (error instanceof IdentityConfigError) throw new ConfigError(error.message);
    throw error;
  }
}

/** Opt-in writes (ADR-0024): both switches off unless set; the limits are bounded. */
function writesFrom(env: Env): WritesConfig {
  return {
    enabled: flag('MB_WRITES', env['MB_WRITES']),
    experimental: flag('MB_WRITES_EXPERIMENTAL', env['MB_WRITES_EXPERIMENTAL']),
    limitPerGrant: int('MB_WRITE_LIMIT_GRANT', env['MB_WRITE_LIMIT_GRANT'], DEFAULT_WRITE_LIMIT_GRANT, 1000),
    limitPerDeployment: int(
      'MB_WRITE_LIMIT_DEPLOYMENT',
      env['MB_WRITE_LIMIT_DEPLOYMENT'],
      DEFAULT_WRITE_LIMIT_DEPLOYMENT,
      10_000,
    ),
    priceChangePct: int(
      'MB_WRITE_PRICE_CHANGE_PCT',
      env['MB_WRITE_PRICE_CHANGE_PCT'],
      DEFAULT_WRITE_PRICE_CHANGE_PCT,
      50,
    ),
    carrierDomains: carrierDomainsFrom(env),
  };
}

function carrierDomainsFrom(env: Env): readonly string[] {
  try {
    return parseCarrierDomains(env['MB_WRITE_CARRIER_DOMAINS']);
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }
}

/** Reads and validates the environment. Messages name settings, never values. */
export function parseServeEnv(env: Env, options: ParseOptions): ServeConfig {
  checkKnownEnv(env, options.knownKeys ?? (options.mode === 'serve' ? SERVE_ENV_KEYS : ADMIN_ENV_KEYS));
  if (!present(env['MB_DATABASE']))
    throw new ConfigError(
      'MB_DATABASE is not set. Set it to the path of the SQLite file, for example /var/lib/mirakl-bridge/bridge.db.',
    );
  if (options.mode === 'serve' && !present(env['MB_PUBLIC_URL']))
    throw new ConfigError(
      'MB_PUBLIC_URL is not set. Set it to the address clients use, for example https://mirakl-bridge.example.com.',
    );
  const publicUrl = present(env['MB_PUBLIC_URL'])
    ? parsePublicUrlSetting(env['MB_PUBLIC_URL'])
    : LOCAL_PUBLIC_URL;
  const listen = parseListen(present(env['MB_LISTEN']) ? env['MB_LISTEN'] : DEFAULT_LISTEN);
  const testMode = flag('MB_TEST_MODE', env['MB_TEST_MODE']);
  const endpointOverride = endpointOverrideFrom(env);
  if (endpointOverride !== undefined && !testMode)
    throw new ConfigError('MB_TEST_ENDPOINT only works together with MB_TEST_MODE=true.');
  const allowedInstanceDomains = (list(env['MB_ALLOWED_INSTANCE_DOMAINS']) ?? []).map((d) => d.toLowerCase());
  for (const d of allowedInstanceDomains)
    if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(d))
      throw new ConfigError(
        'MB_ALLOWED_INSTANCE_DOMAINS must be a comma-separated list of domain names such as marketplace.example.com.',
      );
  const limits = limitsFrom(env);
  const backofficeLinks = backofficeLinksFrom(env);
  const identity = options.mode === 'serve' ? identityFrom(env, testMode) : undefined;
  const oauth = options.mode === 'serve' ? oauthFrom(env) : undefined;
  const app: AppConfig = {
    publicUrl,
    passThrough: flag('MB_PASS_THROUGH', env['MB_PASS_THROUGH']),
    testMode,
    allowedInstanceDomains,
    allowPrivateAddresses: flag('MB_ALLOW_PRIVATE_ADDRESSES', env['MB_ALLOW_PRIVATE_ADDRESSES']),
    limits,
    concurrency: int('MB_CONCURRENCY', env['MB_CONCURRENCY'], DEFAULT_CONCURRENCY, MAX_CONCURRENCY),
    maxRequestBytes: 1_048_576,
    requestTimeoutMs: 120_000,
    rateLimits: DEFAULT_RATE_LIMITS,
    auditRetentionDays: int('MB_AUDIT_RETENTION_DAYS', env['MB_AUDIT_RETENTION_DAYS'], 90, 3650),
    ...(identity === undefined ? {} : { identity }),
    ...(oauth === undefined ? {} : { oauth }),
    publicCatalogue: flag('MB_PUBLIC_CATALOGUE', env['MB_PUBLIC_CATALOGUE']),
    ...(backofficeLinks === undefined ? {} : { backofficeLinks }),
    writes: writesFrom(env),
    cache: flag('MB_CACHE', env['MB_CACHE']),
    views: flag('MB_VIEWS', env['MB_VIEWS']),
    outputSchemas: flag('MB_OUTPUT_SCHEMAS', env['MB_OUTPUT_SCHEMAS']),
  };
  return {
    database: (env['MB_DATABASE'] as string).trim(),
    masterKey: present(env['MB_MASTER_KEY']) ? env['MB_MASTER_KEY'] : undefined,
    masterKeyPrevious: present(env['MB_MASTER_KEY_PREVIOUS']) ? env['MB_MASTER_KEY_PREVIOUS'] : undefined,
    listen,
    app,
    ...(options.mode === 'serve' ? telemetryFrom(env) : {}),
    endpointOverride,
    tasks: flag('MB_TASKS', env['MB_TASKS']),
    auditLog: flag('MB_AUDIT_LOG', env['MB_AUDIT_LOG']),
    trustedProxies: parseTrustedProxies(list(env['MB_TRUSTED_PROXIES']) ?? []),
    logLevel: oneOf('MB_LOG_LEVEL', env['MB_LOG_LEVEL'], ['debug', 'info', 'warn', 'error'] as const, 'info'),
  };
}
