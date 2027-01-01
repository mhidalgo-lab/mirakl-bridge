// SPDX-License-Identifier: Apache-2.0
// Configuration for stdio mode (docs/guide/configuration.md). Two sources:
//   A. MB_* environment variables: one connection, named "default";
//   B. MB_CONFIG: a YAML file with named connections; secrets only as ${ENV} references, never inline.
// Every MB_* name is known: an unknown one fails startup with the list of valid names, so a typo never silently
// changes which marketplace or credential the server uses. Secrets never come from command-line flags.
import { readFileSync } from 'node:fs';
import {
  type BackofficeLinks,
  type Connection,
  type ConnectionAuth,
  connectionProblems,
  DEFAULT_CONCURRENCY,
  DEFAULT_GROUPS,
  DEFAULT_LIMITS,
  DEFAULT_PRICE_CHANGE_PCT,
  DEFAULT_TOKEN_URL,
  DEFAULT_WRITE_LIMIT,
  HARD_LIMITS,
  isLoopbackEndpoint,
  type Limits,
  MAX_CONCURRENCY,
  makeConnection,
  normaliseApiBase,
  parseBackofficeLinks,
  parseCarrierDomains,
  parseRoleBackofficeLinks,
  parseTelemetrySettings,
  ROLES,
  type Role,
  type RoleBackofficeLinks,
  Secret,
  TELEMETRY_ENV_KEYS,
  TelemetryConfigError,
  type TelemetrySettings,
  TOOL_GROUPS,
  type ToolGroup,
  tokenUrlProblems,
} from '@mirakl-bridge/core';
import { parse as parseYaml } from 'yaml';
import {
  bindingFor,
  Keychain,
  KeychainError,
  REFERENCE_PREFIX,
  type SecretKind,
} from './keychain/keychain.ts';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * An instance address, every other setting right, and no credential at all: `stdio` answers this with the setup tool
 * instead of exiting. `config` is what the settings give with a stand-in credential, for the checks that follow.
 */
export class MissingCredentialError extends ConfigError {
  readonly config: ServerConfig;
  constructor(message: string, config: ServerConfig) {
    super(message);
    this.config = config;
  }
}

const CREDENTIAL_KEYS = ['MB_API_KEY', 'MB_TOKEN', 'MB_OAUTH_CLIENT_ID', 'MB_OAUTH_CLIENT_SECRET'] as const;

export const ENV_KEYS = [
  'MB_CONFIG',
  'MB_CONNECTION',
  'MB_URL',
  'MB_ROLE',
  'MB_API_KEY',
  'MB_TOKEN',
  'MB_OAUTH_CLIENT_ID',
  'MB_OAUTH_CLIENT_SECRET',
  'MB_OAUTH_TOKEN_URL',
  'MB_SHOP_ID',
  'MB_LOCALE',
  'MB_CUSTOMER_DATA',
  'MB_BACKOFFICE_LINKS',
  'MB_ACCOUNTING',
  'MB_WRITES',
  'MB_WRITES_EXPERIMENTAL',
  'MB_VIEWS',
  'MB_OUTPUT_SCHEMAS',
  'MB_WRITE_LIMIT',
  'MB_WRITE_PRICE_CHANGE_PCT',
  'MB_WRITE_CARRIER_DOMAINS',
  'MB_TASKS',
  'MB_TOOLS',
  'MB_GROUPS',
  'MB_CALL_BUDGET',
  'MB_CONCURRENCY',
  'MB_CACHE',
  'MB_LIMITS_DEFAULT_ROWS',
  'MB_LIMITS_MAX_ROWS',
  'MB_LIMITS_RESPONSE_BYTES',
  'MB_LIMITS_TIMEOUT_MS',
  'MB_LOG_LEVEL',
  'MB_TEST_ENDPOINT',
  // Self-monitoring (ADR-0029).
  ...TELEMETRY_ENV_KEYS,
] as const;

/** Settings that configure the one connection of the environment; refused next to MB_CONFIG. */
export const SINGLE_CONNECTION_KEYS = [
  'MB_URL',
  'MB_API_KEY',
  'MB_TOKEN',
  'MB_OAUTH_CLIENT_ID',
  'MB_OAUTH_CLIENT_SECRET',
  'MB_SHOP_ID',
  'MB_LOCALE',
  'MB_CUSTOMER_DATA',
  'MB_BACKOFFICE_LINKS',
  'MB_ACCOUNTING',
  'MB_WRITES',
] as const;

/** Names used by the live suite and the repository scripts, never by the server. */
export const IGNORED_PREFIXES = ['MB_LIVE_', 'MB_DENYLIST'];

export interface ServerConfig {
  readonly kind: 'ready';
  readonly source: 'env' | 'file';
  readonly connections: readonly Connection[];
  readonly defaultConnection: string;
  readonly tools: readonly string[] | undefined;
  readonly groups: readonly ToolGroup[];
  readonly limits: Limits;
  readonly concurrency: number;
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
  readonly endpointOverride: string | undefined;
  /** Self-monitoring (ADR-0029): absent when off. */
  readonly telemetry?: TelemetrySettings;
  /** `MB_CACHE` (ADR-0025): the query cache. Absent: off. */
  readonly cache?: boolean;
  /** Writes (ADR-0024): absent when no connection has them on. */
  readonly writes?: WritesConfig;
  /** `MB_VIEWS=true` (ADR-0033): offer MCP Apps views to a client that declares the extension. Absent: off. */
  readonly views?: true;
  /** `MB_OUTPUT_SCHEMAS=true` (ADR-0042): send the tools' output schemas in `tools/list`. Absent: off. */
  readonly outputSchemas?: true;
  /** MCP Tasks (ADR-0030, experimental): present and true only with MB_TASKS. */
  readonly tasks?: boolean;
}

/** Settings of the write pipeline on stdio; present only when at least one connection has writes on. */
export interface WritesConfig {
  /** Approved writes per rolling day for this process. */
  readonly dailyLimit: number;
  /** A price change above this percentage needs its own confirmation. */
  readonly priceChangePct: number;
  /** Domains a tracking page may be on (ADR-0036); empty: any. */
  readonly carrierDomains: readonly string[];
}

/** No instance configured: the server starts and its only tool explains what to set. */
export interface SetupConfig {
  readonly kind: 'setup';
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
}

export type LoadedConfig = ServerConfig | SetupConfig;

export type Env = Readonly<Record<string, string | undefined>>;

export const present = (v: string | undefined): v is string => v !== undefined && v.trim() !== '';

export function list(value: string | undefined): string[] | undefined {
  if (!present(value)) return undefined;
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function int(name: string, value: string | undefined, def: number, max: number, min = 1): number {
  if (!present(value)) return def;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new ConfigError(`${name} must be an integer from ${min} to ${max}.`);
  return n;
}

export function oneOf<T extends string>(
  name: string,
  value: string | undefined,
  allowed: readonly T[],
  def: T,
): T {
  if (!present(value)) return def;
  if (!(allowed as readonly string[]).includes(value))
    throw new ConfigError(`${name} must be one of ${allowed.join(', ')}.`);
  return value as T;
}

/** Fails on any MB_* name that is not in `keys` (or referenced by a config file), listing the valid ones. */
export function checkKnownEnv(
  env: Env,
  keys: readonly string[],
  referenced: ReadonlySet<string> = new Set(),
): void {
  const unknown = Object.keys(env).filter(
    (k) =>
      k.startsWith('MB_') &&
      !keys.includes(k) &&
      !referenced.has(k) &&
      !IGNORED_PREFIXES.some((p) => k.startsWith(p)),
  );
  if (unknown.length > 0) {
    throw new ConfigError(
      `Unknown setting${unknown.length === 1 ? '' : 's'} ${unknown.join(', ')}. Valid: ${keys.join(', ')}.`,
    );
  }
}

function checkUnknownEnv(env: Env, referenced: ReadonlySet<string> = new Set()): void {
  checkKnownEnv(env, ENV_KEYS, referenced);
}

export function limitsFrom(env: Env, fileBudget?: number): Limits {
  return {
    ...DEFAULT_LIMITS,
    defaultRows: int(
      'MB_LIMITS_DEFAULT_ROWS',
      env['MB_LIMITS_DEFAULT_ROWS'],
      DEFAULT_LIMITS.defaultRows,
      HARD_LIMITS.defaultRows,
    ),
    maxRows: int(
      'MB_LIMITS_MAX_ROWS',
      env['MB_LIMITS_MAX_ROWS'],
      DEFAULT_LIMITS.maxRows,
      HARD_LIMITS.maxRows,
    ),
    maxResponseBytes: int(
      'MB_LIMITS_RESPONSE_BYTES',
      env['MB_LIMITS_RESPONSE_BYTES'],
      DEFAULT_LIMITS.maxResponseBytes,
      HARD_LIMITS.maxResponseBytes,
      65_536,
    ),
    requestTimeoutMs: int(
      'MB_LIMITS_TIMEOUT_MS',
      env['MB_LIMITS_TIMEOUT_MS'],
      DEFAULT_LIMITS.requestTimeoutMs,
      HARD_LIMITS.requestTimeoutMs,
      1_000,
    ),
    callBudget: int(
      'MB_CALL_BUDGET',
      env['MB_CALL_BUDGET'],
      fileBudget ?? DEFAULT_LIMITS.callBudget,
      HARD_LIMITS.callBudget,
    ),
  };
}

/**
 * The groups served. Without MB_GROUPS: the default groups, plus `accounting` when a connection opts in to it
 * (ADR-0017). With MB_GROUPS: exactly those; `accounting` there still needs a connection that opts in.
 */
function groupsFrom(env: Env, connections: readonly Connection[]): ToolGroup[] {
  const accounting = connections.some((c) => c.accounting === true);
  const writes = connections.some((c) => c.writes === true);
  const names = list(env['MB_GROUPS']);
  if (names === undefined) {
    const base: ToolGroup[] = accounting ? [...DEFAULT_GROUPS, 'accounting'] : [...DEFAULT_GROUPS];
    return writes ? [...base, 'writes'] : base;
  }
  if (names.includes('writes'))
    throw new ConfigError(
      'MB_GROUPS cannot list writes: the writes group is served when a connection turns writes on (MB_WRITES=true, or writes: true in MB_CONFIG) and MB_WRITES_EXPERIMENTAL=true is set. Writes are experimental and unverified.',
    );
  const unknown = names.filter((g) => !(TOOL_GROUPS as readonly string[]).includes(g));
  if (unknown.length > 0)
    throw new ConfigError(
      `Unknown group(s) in MB_GROUPS: ${unknown.join(', ')}. Valid: ${[...DEFAULT_GROUPS, 'accounting'].join(', ')}.`,
    );
  if (names.includes('accounting') && !accounting)
    throw new ConfigError(
      'MB_GROUPS includes accounting, but no connection turns accounting on (MB_ACCOUNTING=true, or accounting: true on a connection in MB_CONFIG).',
    );
  return (writes ? [...names, 'writes'] : names) as ToolGroup[];
}

export function endpointOverrideFrom(env: Env): string | undefined {
  const v = env['MB_TEST_ENDPOINT'];
  if (!present(v)) return undefined;
  if (!isLoopbackEndpoint(v)) {
    throw new ConfigError(
      'MB_TEST_ENDPOINT is for local testing only and must point at a loopback address (127.0.0.1, localhost or [::1]).',
    );
  }
  return v;
}

/** `true` or `false` (also yes/no, 1/0, on/off); unset is false. */
export function flag(name: string, value: unknown): boolean {
  if (value === undefined || value === null || value === '') return false;
  if (typeof value === 'boolean') return value;
  const v = String(value).trim().toLowerCase();
  if (['true', 'yes', '1', 'on'].includes(v)) return true;
  if (['false', 'no', '0', 'off'].includes(v)) return false;
  throw new ConfigError(`${name} must be true or false.`);
}

/**
 * A writes setting turned on. Writes are experimental and unverified (ADR-0024): asking for them without
 * MB_WRITES_EXPERIMENTAL=true is an error, so nobody gets them by accident.
 */
function writesOn(name: string, value: unknown, experimental: boolean): boolean {
  if (!flag(name, value)) return false;
  if (!experimental)
    throw new ConfigError(
      `${name} asks for write tools, which are experimental and unverified against a real marketplace. Set MB_WRITES_EXPERIMENTAL=true as well to accept that, or turn writes off.`,
    );
  return true;
}

function shopIdFrom(name: string, value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n) || n < 1) throw new ConfigError(`${name} must be a positive integer (a shop id).`);
  return n;
}

function finishConnection(
  raw: Omit<Connection, 'credentialId' | 'apiBase'> & { apiBase: string },
  where: string,
): Connection {
  let apiBase: string;
  try {
    apiBase = normaliseApiBase(raw.apiBase);
  } catch {
    throw new ConfigError(`${where}: the instance URL is not a valid URL.`);
  }
  const problems = connectionProblems({ ...raw, apiBase });
  if (problems.length > 0) throw new ConfigError(`${where}: ${problems.join('; ')}.`);
  return makeConnection({ ...raw, apiBase });
}

// ---- Secrets -------------------------------------------------------------------------------------------------------

/** What the connection being built would send a secret to. */
interface SecretTarget {
  readonly keychain: Keychain;
  readonly endpointOverride: string | undefined;
  readonly kind: SecretKind;
  readonly url: string;
  readonly tokenUrl?: string;
}

/**
 * The secret a setting stands for: the value itself, or, for `keychain:<name>`, the stored key, released only when
 * this connection's instance (and token URL) are the ones it was stored for (ADR-0027).
 */
function secretValue(value: string, where: string, target: SecretTarget): Secret {
  const trimmed = value.trim();
  if (!trimmed.startsWith(REFERENCE_PREFIX)) return new Secret(trimmed);
  if (target.endpointOverride !== undefined)
    throw new ConfigError(
      `${where}: a stored key is never sent to MB_TEST_ENDPOINT. Remove MB_TEST_ENDPOINT, or give a test value instead of a ${REFERENCE_PREFIX} reference.`,
    );
  try {
    return target.keychain.release(
      trimmed.slice(REFERENCE_PREFIX.length),
      bindingFor(target.kind, target.url, target.tokenUrl),
    );
  } catch (error) {
    if (error instanceof KeychainError) throw new ConfigError(`${where}: ${error.message}`);
    throw error;
  }
}

type SecretSource = Pick<SecretTarget, 'keychain' | 'endpointOverride'>;

/** `MB_BACKOFFICE_LINKS` (ADR-0026), by role; undefined when unset. Also read by `serve`. */
export function backofficeLinksFrom(env: Env): RoleBackofficeLinks | undefined {
  const value = env['MB_BACKOFFICE_LINKS'];
  if (!present(value)) return undefined;
  try {
    return parseRoleBackofficeLinks(value, 'MB_BACKOFFICE_LINKS');
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }
}

function fileLinks(value: unknown, where: string): BackofficeLinks | undefined {
  if (value === undefined || value === null) return undefined;
  try {
    return parseBackofficeLinks(value, where);
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }
}

// ---- Environment variables -----------------------------------------------------------------------------------------

/** One connection from MB_* variables: exactly one credential (API key, token, or OAuth client). */
function connectionFromEnv(env: Env, experimental: boolean, source: SecretSource): Connection {
  const apiKey = env['MB_API_KEY'];
  const token = env['MB_TOKEN'];
  const clientId = env['MB_OAUTH_CLIENT_ID'];
  const clientSecret = env['MB_OAUTH_CLIENT_SECRET'];
  const given = [present(apiKey), present(token), present(clientId) || present(clientSecret)].filter(
    Boolean,
  ).length;
  if (given > 1)
    throw new ConfigError('Set only one credential: MB_API_KEY, MB_TOKEN, or the MB_OAUTH_CLIENT_* pair.');
  let auth: ConnectionAuth;
  let defaultRole: Role;
  const url = (env['MB_URL'] as string).trim();
  if (present(apiKey)) {
    const target: SecretTarget = { ...source, kind: 'api-key', url };
    auth = { kind: 'api-key', secret: secretValue(apiKey, 'MB_API_KEY', target) };
    defaultRole = 'seller';
  } else if (present(token)) {
    const target: SecretTarget = { ...source, kind: 'token', url };
    auth = { kind: 'bearer', secret: secretValue(token, 'MB_TOKEN', target) };
    defaultRole = 'operator';
  } else {
    if (!present(clientId) || !present(clientSecret))
      throw new ConfigError('OAuth needs both MB_OAUTH_CLIENT_ID and MB_OAUTH_CLIENT_SECRET.');
    const tokenUrl = present(env['MB_OAUTH_TOKEN_URL'])
      ? env['MB_OAUTH_TOKEN_URL'].trim()
      : DEFAULT_TOKEN_URL;
    const target: SecretTarget = { ...source, kind: 'oauth-client-secret', url, tokenUrl };
    auth = {
      kind: 'oauth2',
      clientId: clientId.trim(),
      clientSecret: secretValue(clientSecret, 'MB_OAUTH_CLIENT_SECRET', target),
      tokenUrl,
    };
    defaultRole = 'operator';
  }
  const shopId = shopIdFrom('MB_SHOP_ID', env['MB_SHOP_ID']);
  const role = oneOf('MB_ROLE', env['MB_ROLE'], ROLES, defaultRole);
  const links = backofficeLinksFrom(env)?.[role];
  return finishConnection(
    {
      name: 'default',
      apiBase: url,
      role,
      ...(links === undefined ? {} : { backofficeLinks: links }),
      auth,
      ...(shopId === undefined ? {} : { shopId }),
      ...(present(env['MB_LOCALE']) ? { locale: env['MB_LOCALE'].trim() } : {}),
      ...(flag('MB_CUSTOMER_DATA', env['MB_CUSTOMER_DATA']) ? { customerData: true } : {}),
      ...(flag('MB_ACCOUNTING', env['MB_ACCOUNTING']) ? { accounting: true } : {}),
      ...(writesOn('MB_WRITES', env['MB_WRITES'], experimental) ? { writes: true } : {}),
    },
    'Configuration',
  );
}

// ---- YAML file -----------------------------------------------------------------------------------------------------

/** The keys of an `MB_CONFIG` file: part of the public contract (ADR-0035). */
export const FILE_KEYS = ['connections', 'defaultConnection', 'tools', 'groups', 'callBudget'];
export const CONNECTION_KEYS = [
  'url',
  'role',
  'apiKey',
  'token',
  'oauth',
  'shopId',
  'locale',
  'customerData',
  'accounting',
  'writes',
  'backofficeLinks',
];
export const OAUTH_KEYS = ['clientId', 'clientSecret', 'tokenUrl'];
const ENV_REF_RE = /^\$\{([A-Z][A-Z0-9_]{0,63})\}$/;

const isMap = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

function checkKeys(obj: Record<string, unknown>, allowed: readonly string[], where: string): void {
  const unknown = Object.keys(obj).filter((k) => !allowed.includes(k));
  if (unknown.length > 0)
    throw new ConfigError(`${where}: unknown key(s) ${unknown.join(', ')}. Valid: ${allowed.join(', ')}.`);
}

function str(obj: Record<string, unknown>, key: string, where: string): string | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new ConfigError(`${where}.${key} must be a string.`);
  return v;
}

/**
 * `${NAME}` resolved from the environment, or `keychain:<name>`. A literal secret in the file is refused: files get
 * copied and committed.
 */
function secretRef(value: string, env: Env, where: string, target: SecretTarget): Secret {
  if (value.startsWith(REFERENCE_PREFIX)) return secretValue(value, where, target);
  const m = ENV_REF_RE.exec(value);
  if (!m?.[1]) {
    throw new ConfigError(
      `${where} must be an environment reference such as \${MB_SHOP_KEY} or a stored key such as ${REFERENCE_PREFIX}shop, never the secret itself.`,
    );
  }
  const resolved = env[m[1]];
  if (!present(resolved)) throw new ConfigError(`${where} refers to ${m[1]}, which is not set.`);
  return secretValue(resolved, where, target);
}

function fileConnection(
  name: string,
  value: unknown,
  env: Env,
  experimental: boolean,
  source: SecretSource,
): Connection {
  const where = `connections.${name}`;
  if (!isMap(value)) throw new ConfigError(`${where} must be a mapping.`);
  checkKeys(value, CONNECTION_KEYS, where);
  const url = str(value, 'url', where);
  if (url === undefined) throw new ConfigError(`${where}: url is required (the instance address).`);
  const apiKey = str(value, 'apiKey', where);
  const token = str(value, 'token', where);
  const oauth = value['oauth'];
  const given = [apiKey !== undefined, token !== undefined, oauth !== undefined].filter(Boolean).length;
  if (given !== 1) throw new ConfigError(`${where}: set exactly one of apiKey, token or oauth.`);
  let auth: ConnectionAuth;
  let defaultRole: Role;
  if (apiKey !== undefined) {
    const target: SecretTarget = { ...source, kind: 'api-key', url };
    auth = { kind: 'api-key', secret: secretRef(apiKey, env, `${where}.apiKey`, target) };
    defaultRole = 'seller';
  } else if (token !== undefined) {
    const target: SecretTarget = { ...source, kind: 'token', url };
    auth = { kind: 'bearer', secret: secretRef(token, env, `${where}.token`, target) };
    defaultRole = 'operator';
  } else {
    if (!isMap(oauth)) throw new ConfigError(`${where}.oauth must be a mapping.`);
    checkKeys(oauth, OAUTH_KEYS, `${where}.oauth`);
    const clientId = str(oauth, 'clientId', `${where}.oauth`);
    const secret = str(oauth, 'clientSecret', `${where}.oauth`);
    if (clientId === undefined || secret === undefined)
      throw new ConfigError(`${where}.oauth needs clientId and clientSecret.`);
    const tokenUrl = str(oauth, 'tokenUrl', `${where}.oauth`) ?? DEFAULT_TOKEN_URL;
    const target: SecretTarget = { ...source, kind: 'oauth-client-secret', url, tokenUrl };
    auth = {
      kind: 'oauth2',
      clientId,
      clientSecret: secretRef(secret, env, `${where}.oauth.clientSecret`, target),
      tokenUrl,
    };
    defaultRole = 'operator';
  }
  const shopId = shopIdFrom(`${where}.shopId`, value['shopId']);
  const locale = str(value, 'locale', where);
  const links = fileLinks(value['backofficeLinks'], `${where}.backofficeLinks`);
  return finishConnection(
    {
      name,
      apiBase: url,
      role: oneOf(`${where}.role`, str(value, 'role', where), ROLES, defaultRole),
      auth,
      ...(shopId === undefined ? {} : { shopId }),
      ...(locale === undefined ? {} : { locale }),
      ...(links === undefined ? {} : { backofficeLinks: links }),
      ...(flag(`${where}.customerData`, value['customerData']) ? { customerData: true } : {}),
      ...(flag(`${where}.accounting`, value['accounting']) ? { accounting: true } : {}),
      ...(writesOn(`${where}.writes`, value['writes'], experimental) ? { writes: true } : {}),
    },
    where,
  );
}

export function parseConfigFile(
  text: string,
  env: Env,
  keychain: Keychain = new Keychain(),
): {
  connections: Connection[];
  defaultConnection: string;
  tools?: string[];
  groups?: string[];
  callBudget?: number;
} {
  let doc: unknown;
  try {
    doc = parseYaml(text, { maxAliasCount: 0 });
  } catch (e) {
    throw new ConfigError(
      `MB_CONFIG is not valid YAML: ${e instanceof Error ? e.message.split('\n')[0] : 'parse error'}.`,
    );
  }
  if (!isMap(doc)) throw new ConfigError('MB_CONFIG must be a YAML mapping.');
  checkKeys(doc, FILE_KEYS, 'MB_CONFIG');
  const raw = doc['connections'];
  if (!isMap(raw) || Object.keys(raw).length === 0)
    throw new ConfigError('connections must be a mapping with at least one named connection.');
  const source: SecretSource = { keychain, endpointOverride: endpointOverrideFrom(env) };
  const experimental = flag('MB_WRITES_EXPERIMENTAL', env['MB_WRITES_EXPERIMENTAL']);
  const connections = Object.entries(raw).map(([name, value]) =>
    fileConnection(name, value, env, experimental, source),
  );
  const defaultConnection =
    typeof doc['defaultConnection'] === 'string'
      ? doc['defaultConnection']
      : (connections[0] as Connection).name;
  if (!connections.some((c) => c.name === defaultConnection))
    throw new ConfigError(`defaultConnection "${defaultConnection}" is not one of the connections.`);
  const names = (k: string): string[] | undefined => {
    const v = doc[k];
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string'))
      throw new ConfigError(`${k} must be a list of names.`);
    return v as string[];
  };
  const tools = names('tools');
  const groups = names('groups');
  const budget = doc['callBudget'];
  if (budget !== undefined && (typeof budget !== 'number' || !Number.isInteger(budget)))
    throw new ConfigError('callBudget must be an integer.');
  return {
    connections,
    defaultConnection,
    ...(tools ? { tools } : {}),
    ...(groups ? { groups } : {}),
    ...(typeof budget === 'number' ? { callBudget: budget } : {}),
  };
}

const tasksFrom = (env: Env): { tasks?: boolean } =>
  flag('MB_TASKS', env['MB_TASKS']) ? { tasks: true } : {};

/** The write settings, validated whenever they are given; served only when a connection has writes on. */
function writesFrom(env: Env, connections: readonly Connection[]): { writes?: WritesConfig } {
  const dailyLimit = int('MB_WRITE_LIMIT', env['MB_WRITE_LIMIT'], DEFAULT_WRITE_LIMIT, 200);
  const priceChangePct = int(
    'MB_WRITE_PRICE_CHANGE_PCT',
    env['MB_WRITE_PRICE_CHANGE_PCT'],
    DEFAULT_PRICE_CHANGE_PCT,
    50,
  );
  let carrierDomains: readonly string[];
  try {
    carrierDomains = parseCarrierDomains(env['MB_WRITE_CARRIER_DOMAINS']);
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }
  return connections.some((c) => c.writes === true)
    ? { writes: { dailyLimit, priceChangePct, carrierDomains } }
    : {};
}

const viewsFrom = (env: Env): { views?: true } => (flag('MB_VIEWS', env['MB_VIEWS']) ? { views: true } : {});
const outputSchemasFrom = (env: Env): { outputSchemas?: true } =>
  flag('MB_OUTPUT_SCHEMAS', env['MB_OUTPUT_SCHEMAS']) ? { outputSchemas: true } : {};

/** Self-monitoring (ADR-0029): nothing unless MB_OTEL is on. */
export function telemetryFrom(env: Env): { telemetry?: TelemetrySettings } {
  try {
    const telemetry = parseTelemetrySettings(env);
    return telemetry === undefined ? {} : { telemetry };
  } catch (error) {
    if (error instanceof TelemetryConfigError) throw new ConfigError(error.message);
    throw error;
  }
}

// ---- Entry point ---------------------------------------------------------------------------------------------------

export function loadConfig(
  env: Env,
  readFile: (path: string) => string = (p) => readFileSync(p, 'utf8'),
  keychain: Keychain = new Keychain(),
): LoadedConfig {
  const path = env['MB_CONFIG'];
  let text: string | undefined;
  if (present(path)) {
    try {
      text = readFile(path);
    } catch {
      throw new ConfigError('MB_CONFIG points at a file that cannot be read.');
    }
  }
  // Secret references in the file may use MB_-prefixed names: those are known names too.
  checkUnknownEnv(
    env,
    new Set([...(text ?? '').matchAll(/\$\{([A-Z][A-Z0-9_]{0,63})\}/g)].map((m) => m[1] as string)),
  );
  const logLevel = oneOf(
    'MB_LOG_LEVEL',
    env['MB_LOG_LEVEL'],
    ['debug', 'info', 'warn', 'error'] as const,
    'info',
  );
  const endpointOverride = endpointOverrideFrom(env);
  const concurrency = int('MB_CONCURRENCY', env['MB_CONCURRENCY'], DEFAULT_CONCURRENCY, MAX_CONCURRENCY);
  if (text !== undefined) {
    const single = SINGLE_CONNECTION_KEYS.filter((k) => present(env[k]));
    if (single.length > 0)
      throw new ConfigError(
        `MB_CONFIG is set, so ${single.join(', ')} would be ignored. Set them per connection in the file (secrets as \${NAME} references under other names) and remove these.`,
      );
    const file = parseConfigFile(text, env, keychain);
    const defaultConnection = present(env['MB_CONNECTION']) ? env['MB_CONNECTION'] : file.defaultConnection;
    if (!file.connections.some((c) => c.name === defaultConnection))
      throw new ConfigError(
        `MB_CONNECTION "${defaultConnection}" is not one of the connections in MB_CONFIG.`,
      );
    let groups = groupsFrom(env, file.connections);
    if (file.groups && env['MB_GROUPS'] === undefined)
      groups = groupsFrom({ MB_GROUPS: file.groups.join(',') }, file.connections);
    return {
      kind: 'ready',
      source: 'file',
      connections: file.connections,
      defaultConnection,
      tools: list(env['MB_TOOLS']) ?? file.tools,
      groups,
      limits: limitsFrom(env, file.callBudget),
      concurrency,
      logLevel,
      endpointOverride,
      cache: flag('MB_CACHE', env['MB_CACHE']),
      ...writesFrom(env, file.connections),
      ...viewsFrom(env),
      ...outputSchemasFrom(env),
      ...telemetryFrom(env),
      ...tasksFrom(env),
    };
  }
  if (!present(env['MB_URL'])) return { kind: 'setup', logLevel };
  if (!CREDENTIAL_KEYS.some((k) => present(env[k]))) {
    // Every other mistake comes first: the settings are checked as if an API key were there.
    const config = loadConfig({ ...env, MB_API_KEY: 'not-a-key' }, readFile, keychain) as ServerConfig;
    const tokenUrl = env['MB_OAUTH_TOKEN_URL'];
    if (present(tokenUrl) && tokenUrlProblems(tokenUrl.trim()).length > 0)
      throw new ConfigError(`Configuration: ${tokenUrlProblems(tokenUrl.trim()).join('; ')}.`);
    throw new MissingCredentialError(
      'MB_URL is set but no credential is: set MB_API_KEY (a shop or operator API key), MB_TOKEN (an operator bearer token) or MB_OAUTH_CLIENT_ID and MB_OAUTH_CLIENT_SECRET.',
      config,
    );
  }
  const connection = connectionFromEnv(env, flag('MB_WRITES_EXPERIMENTAL', env['MB_WRITES_EXPERIMENTAL']), {
    keychain,
    endpointOverride,
  });
  return {
    kind: 'ready',
    source: 'env',
    connections: [connection],
    defaultConnection: 'default',
    tools: list(env['MB_TOOLS']),
    groups: groupsFrom(env, [connection]),
    limits: limitsFrom(env),
    concurrency,
    logLevel,
    endpointOverride,
    cache: flag('MB_CACHE', env['MB_CACHE']),
    ...writesFrom(env, [connection]),
    ...viewsFrom(env),
    ...outputSchemasFrom(env),
    ...telemetryFrom(env),
    ...tasksFrom(env),
  };
}
