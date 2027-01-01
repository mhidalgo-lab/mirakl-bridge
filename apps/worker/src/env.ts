// SPDX-License-Identifier: Apache-2.0
// The Worker's bindings and settings (ADR-0019). The names follow `serve` (ADR-0018) where the meaning is the same; the
// settings that only make sense for a process (database path, listen address, reverse proxies, private addresses) are
// not accepted here and fail with a hint, like any other unknown MB_* name.
import {
  IDENTITY_ENV_KEYS,
  type IdentityConfig,
  IdentityConfigError,
  parseClientHostPatterns,
  parseIdentityConfig,
} from '@mirakl-bridge/auth';
import {
  DEFAULT_CONCURRENCY,
  DEFAULT_LIMITS,
  HARD_LIMITS,
  isLoopbackEndpoint,
  type Limits,
  MAX_CONCURRENCY,
  parseCarrierDomains,
  parseRoleBackofficeLinks,
  parseTelemetrySettings,
  type RoleBackofficeLinks,
  TELEMETRY_ENV_KEYS,
  TelemetryConfigError,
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
import type { D1DatabaseLike } from '@mirakl-bridge/storage-d1';
import { budgetReason, isPlanName, PLANS, type PlanPreset } from './plans.ts';

/** What the platform hands the Worker: the D1 binding, vars and secrets. Other bindings are ignored. */
export interface WorkerEnv {
  readonly DB?: D1DatabaseLike;
  readonly [name: string]: unknown;
}

/** A configuration problem. The message names settings, never their values; safe to log, never sent to a client. */
export class WorkerConfigError extends Error {
  override readonly name = 'WorkerConfigError';
}

/** Names the Worker reads. */
export const WORKER_ENV_KEYS = [
  'MB_MASTER_KEY',
  'MB_MASTER_KEY_PREVIOUS',
  'MB_PUBLIC_URL',
  'MB_ALLOWED_INSTANCE_DOMAINS',
  'MB_AUDIT_RETENTION_DAYS',
  // Audit rows also as log lines (ADR-0040): they reach Workers Logs.
  'MB_AUDIT_LOG',
  'MB_PASS_THROUGH',
  'MB_TEST_MODE',
  'MB_TEST_ENDPOINT',
  'MB_PLAN',
  'MB_CALL_BUDGET',
  'MB_CONCURRENCY',
  'MB_CACHE',
  'MB_LIMITS_DEFAULT_ROWS',
  'MB_LIMITS_MAX_ROWS',
  'MB_LIMITS_RESPONSE_BYTES',
  'MB_LIMITS_TIMEOUT_MS',
  'MB_LOG_LEVEL',
  // Sign-in (ADR-0022). The client secrets are Worker secrets (`wrangler secret put`), never `vars`.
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
  // Self-monitoring (ADR-0029). MB_OTEL_HEADERS is a Worker secret (`wrangler secret put`), never a `var`.
  ...TELEMETRY_ENV_KEYS.filter((name) => name !== 'MB_OTEL_INTERVAL_MS'),
] as const;

/** `serve` settings that have no meaning on Workers, with the reason given to the operator. */
const NOT_ON_WORKERS: Readonly<Record<string, string>> = {
  MB_DATABASE: 'the Worker uses its D1 binding "DB"',
  MB_LISTEN: 'the platform serves the Worker',
  MB_TRUSTED_PROXIES: 'the client address comes from the CF-Connecting-IP header Cloudflare sets',
  MB_ALLOW_PRIVATE_ADDRESSES: 'a Worker cannot reach private networks',
  MB_OTEL_INTERVAL_MS: 'a Worker exports after each request that called a tool',
  MB_TASKS:
    'MCP Tasks need a process that outlives the request, and a Worker may cancel work 30 seconds after its response (ADR-0030); use the Node server for tasks',
};

export interface WorkerConfig {
  readonly app: AppConfig;
  readonly plan: PlanPreset;
  /** Self-monitoring (ADR-0029): absent when off. */
  readonly telemetry?: TelemetrySettings;
  readonly masterKey: string | undefined;
  readonly masterKeyPrevious: string | undefined;
  readonly endpointOverride: string | undefined;
  /** `MB_AUDIT_LOG` (default false): every audit row also goes to the Worker's log (ADR-0040). */
  readonly auditLog: boolean;
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
}

/** Vars may be JSON values in wrangler configuration; settings are read as text. */
function text(env: WorkerEnv, name: string): string | undefined {
  const v = env[name];
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string') return v.trim() === '' ? undefined : v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  throw new WorkerConfigError(`${name} must be text.`);
}

function flag(name: string, value: string | undefined): boolean {
  if (value === undefined) return false;
  const v = value.toLowerCase();
  if (['true', 'yes', '1', 'on'].includes(v)) return true;
  if (['false', 'no', '0', 'off'].includes(v)) return false;
  throw new WorkerConfigError(`${name} must be true or false.`);
}

function int(name: string, value: string | undefined, def: number, max: number, min = 1): number {
  if (value === undefined) return def;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new WorkerConfigError(`${name} must be an integer from ${min} to ${max}.`);
  return n;
}

function list(value: string | undefined): string[] {
  return value === undefined
    ? []
    : value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
}

function publicUrl(value: string | undefined): string {
  if (value === undefined)
    throw new WorkerConfigError(
      'MB_PUBLIC_URL is not set. Set it to the address clients use, for example https://mirakl-bridge.<account>.workers.dev.',
    );
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new WorkerConfigError(
      'MB_PUBLIC_URL must be an absolute URL such as https://mirakl-bridge.example.com.',
    );
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new WorkerConfigError('MB_PUBLIC_URL must start with https:// (or http:// for local testing).');
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '')
    throw new WorkerConfigError('MB_PUBLIC_URL must not contain credentials, a query or a fragment.');
  if (url.pathname !== '/')
    throw new WorkerConfigError(
      'MB_PUBLIC_URL must be an origin without a path (the server answers at /w/<slug>/mcp).',
    );
  return url.origin;
}

/** `MB_PLAN`: `free` (default) or `paid`. */
function planFrom(env: WorkerEnv): PlanPreset {
  const value = text(env, 'MB_PLAN')?.toLowerCase();
  if (value === undefined) return PLANS.free;
  if (!isPlanName(value)) throw new WorkerConfigError('MB_PLAN must be free or paid.');
  return PLANS[value];
}

/** An explicit setting may tighten the preset, never exceed it; the message names the setting and the plan. */
function within(plan: PlanPreset, name: string, value: number, ceiling: number, unit: string): number {
  if (value > ceiling)
    throw new WorkerConfigError(
      `${name} is ${value}, above the ${ceiling} ${unit} the ${plan.label} plan preset allows (MB_PLAN=${plan.name}). Lower it${plan.name === 'free' ? ', or set MB_PLAN=paid if the Worker is on the Workers Paid plan' : ''}.`,
    );
  return value;
}

function limitsFrom(env: WorkerEnv, plan: PlanPreset): Limits {
  const callBudget = within(
    plan,
    'MB_CALL_BUDGET',
    int('MB_CALL_BUDGET', text(env, 'MB_CALL_BUDGET'), plan.callBudget, HARD_LIMITS.callBudget),
    plan.maxCallBudget,
    'upstream requests per call',
  );
  const maxResponseBytes = within(
    plan,
    'MB_LIMITS_RESPONSE_BYTES',
    int(
      'MB_LIMITS_RESPONSE_BYTES',
      text(env, 'MB_LIMITS_RESPONSE_BYTES'),
      plan.responseBytes,
      HARD_LIMITS.maxResponseBytes,
      65_536,
    ),
    plan.maxResponseBytes,
    'bytes per upstream response',
  );
  return {
    ...DEFAULT_LIMITS,
    defaultRows: int(
      'MB_LIMITS_DEFAULT_ROWS',
      text(env, 'MB_LIMITS_DEFAULT_ROWS'),
      DEFAULT_LIMITS.defaultRows,
      HARD_LIMITS.defaultRows,
    ),
    maxRows: int(
      'MB_LIMITS_MAX_ROWS',
      text(env, 'MB_LIMITS_MAX_ROWS'),
      DEFAULT_LIMITS.maxRows,
      HARD_LIMITS.maxRows,
    ),
    maxResponseBytes,
    requestTimeoutMs: int(
      'MB_LIMITS_TIMEOUT_MS',
      text(env, 'MB_LIMITS_TIMEOUT_MS'),
      DEFAULT_LIMITS.requestTimeoutMs,
      HARD_LIMITS.requestTimeoutMs,
      1_000,
    ),
    callBudget,
  };
}

/** Same built-in request limits as `serve` (ADR-0018). */
const RATE_LIMITS = {
  perUserPerMinute: 300,
  perDevicePerMinute: 120,
  perAdminPerMinute: 120,
  authFailuresPerMinute: 30,
} as const;

/** The sign-in settings, read as text from vars and secrets; a half-configured provider names the missing setting. */
function identityFrom(env: WorkerEnv, testMode: boolean): IdentityConfig {
  const values: Record<string, string | undefined> = {};
  for (const name of IDENTITY_ENV_KEYS) values[name] = text(env, name);
  try {
    return parseIdentityConfig(values, { testMode });
  } catch (error) {
    if (error instanceof IdentityConfigError) throw new WorkerConfigError(error.message);
    throw error;
  }
}

/** OAuth for MCP clients (ADR-0023): off unless MB_OAUTH=true, and served only when sign-in is configured too. */
function oauthFrom(env: WorkerEnv): OAuthConfig {
  try {
    return {
      enabled: flag('MB_OAUTH', text(env, 'MB_OAUTH')),
      clientHosts: parseClientHostPatterns(text(env, 'MB_OAUTH_CLIENT_HOSTS')),
    };
  } catch (error) {
    if (error instanceof IdentityConfigError) throw new WorkerConfigError(error.message);
    throw error;
  }
}

/** `MB_BACKOFFICE_LINKS` (ADR-0026). */
function backofficeLinksFrom(env: WorkerEnv): { backofficeLinks?: RoleBackofficeLinks } {
  const value = text(env, 'MB_BACKOFFICE_LINKS');
  if (value === undefined) return {};
  try {
    return { backofficeLinks: parseRoleBackofficeLinks(value, 'MB_BACKOFFICE_LINKS') };
  } catch (error) {
    throw new WorkerConfigError((error as Error).message);
  }
}

/** Opt-in writes (ADR-0024): both switches off unless set; the limits are bounded. */
function writesFrom(env: WorkerEnv, plan: PlanPreset): WritesConfig {
  return {
    maxCost: plan.writeCostCeiling,
    enabled: flag('MB_WRITES', text(env, 'MB_WRITES')),
    experimental: flag('MB_WRITES_EXPERIMENTAL', text(env, 'MB_WRITES_EXPERIMENTAL')),
    limitPerGrant: int(
      'MB_WRITE_LIMIT_GRANT',
      text(env, 'MB_WRITE_LIMIT_GRANT'),
      DEFAULT_WRITE_LIMIT_GRANT,
      1000,
    ),
    limitPerDeployment: int(
      'MB_WRITE_LIMIT_DEPLOYMENT',
      text(env, 'MB_WRITE_LIMIT_DEPLOYMENT'),
      DEFAULT_WRITE_LIMIT_DEPLOYMENT,
      10_000,
    ),
    priceChangePct: int(
      'MB_WRITE_PRICE_CHANGE_PCT',
      text(env, 'MB_WRITE_PRICE_CHANGE_PCT'),
      DEFAULT_WRITE_PRICE_CHANGE_PCT,
      50,
    ),
    carrierDomains: carrierDomainsFrom(env),
  };
}

function carrierDomainsFrom(env: WorkerEnv): readonly string[] {
  try {
    return parseCarrierDomains(text(env, 'MB_WRITE_CARRIER_DOMAINS'));
  } catch (error) {
    throw new WorkerConfigError((error as Error).message);
  }
}

/** Self-monitoring (ADR-0029): nothing unless MB_OTEL is on. */
function telemetryFrom(env: WorkerEnv): { telemetry?: TelemetrySettings } {
  const values: Record<string, string | undefined> = {};
  for (const name of TELEMETRY_ENV_KEYS) values[name] = text(env, name);
  try {
    const telemetry = parseTelemetrySettings(values);
    return telemetry === undefined ? {} : { telemetry };
  } catch (error) {
    if (error instanceof TelemetryConfigError) throw new WorkerConfigError(error.message);
    throw error;
  }
}

/** Reads and validates the Worker's settings. Throws `WorkerConfigError`; messages name settings, never values. */
export function parseWorkerEnv(env: WorkerEnv): WorkerConfig {
  const names = Object.keys(env).filter((k) => k.startsWith('MB_'));
  const misplaced = names.filter((k) => NOT_ON_WORKERS[k] !== undefined);
  if (misplaced.length > 0)
    throw new WorkerConfigError(
      misplaced.map((k) => `${k} is not a Worker setting: ${NOT_ON_WORKERS[k]}.`).join(' ') + ' Remove it.',
    );
  const unknown = names.filter((k) => !(WORKER_ENV_KEYS as readonly string[]).includes(k));
  if (unknown.length > 0)
    throw new WorkerConfigError(
      `Unknown setting${unknown.length === 1 ? '' : 's'} ${unknown.join(', ')}. Valid: ${WORKER_ENV_KEYS.join(', ')}.`,
    );

  const testMode = flag('MB_TEST_MODE', text(env, 'MB_TEST_MODE'));
  const endpointOverride = text(env, 'MB_TEST_ENDPOINT');
  if (endpointOverride !== undefined) {
    if (!testMode)
      throw new WorkerConfigError('MB_TEST_ENDPOINT only works together with MB_TEST_MODE=true.');
    if (!isLoopbackEndpoint(endpointOverride))
      throw new WorkerConfigError(
        'MB_TEST_ENDPOINT is for local testing only and must point at a loopback address (127.0.0.1, localhost or [::1]).',
      );
  }
  const allowedInstanceDomains = list(text(env, 'MB_ALLOWED_INSTANCE_DOMAINS')).map((d) => d.toLowerCase());
  for (const d of allowedInstanceDomains)
    if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(d))
      throw new WorkerConfigError(
        'MB_ALLOWED_INSTANCE_DOMAINS must be a comma-separated list of domain names such as marketplace.example.com.',
      );
  const level = text(env, 'MB_LOG_LEVEL') ?? 'info';
  if (!['debug', 'info', 'warn', 'error'].includes(level))
    throw new WorkerConfigError('MB_LOG_LEVEL must be one of debug, info, warn, error.');

  const plan = planFrom(env);
  const limits = limitsFrom(env, plan);
  const app: AppConfig = {
    publicUrl: publicUrl(text(env, 'MB_PUBLIC_URL')),
    passThrough: flag('MB_PASS_THROUGH', text(env, 'MB_PASS_THROUGH')),
    testMode,
    allowedInstanceDomains,
    allowPrivateAddresses: false,
    limits,
    budgetReason: budgetReason(plan, limits.callBudget, text(env, 'MB_CALL_BUDGET') !== undefined),
    concurrency: int('MB_CONCURRENCY', text(env, 'MB_CONCURRENCY'), DEFAULT_CONCURRENCY, MAX_CONCURRENCY),
    maxRequestBytes: 1_048_576,
    requestTimeoutMs: 120_000,
    rateLimits: RATE_LIMITS,
    auditRetentionDays: int('MB_AUDIT_RETENTION_DAYS', text(env, 'MB_AUDIT_RETENTION_DAYS'), 90, 3650),
    identity: identityFrom(env, testMode),
    oauth: oauthFrom(env),
    publicCatalogue: flag('MB_PUBLIC_CATALOGUE', text(env, 'MB_PUBLIC_CATALOGUE')),
    ...backofficeLinksFrom(env),
    writes: writesFrom(env, plan),
    cache: flag('MB_CACHE', text(env, 'MB_CACHE')),
    views: flag('MB_VIEWS', text(env, 'MB_VIEWS')),
    outputSchemas: flag('MB_OUTPUT_SCHEMAS', text(env, 'MB_OUTPUT_SCHEMAS')),
  };
  return {
    app,
    plan,
    ...telemetryFrom(env),
    masterKey: text(env, 'MB_MASTER_KEY'),
    masterKeyPrevious: text(env, 'MB_MASTER_KEY_PREVIOUS'),
    endpointOverride,
    auditLog: flag('MB_AUDIT_LOG', text(env, 'MB_AUDIT_LOG')),
    logLevel: level as WorkerConfig['logLevel'],
  };
}
