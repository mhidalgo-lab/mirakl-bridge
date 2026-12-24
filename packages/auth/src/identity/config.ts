// SPDX-License-Identifier: Apache-2.0
// Identity configuration from the `MB_*` variables of ADR-0022, shared by `serve` and the Worker. Validation errors
// name the variable, never its value. Client secrets are wrapped in `Secret` at once.
import { type Clock, type FetchLike, Secret } from '@mirakl-bridge/core';
import { createCloudflareAccessProvider, isAccessAudience, normalizeAccessTeam } from './cf-access.ts';
import { IdentityConfigError } from './errors.ts';
import { createGitHubProvider, GITHUB_HOSTS } from './github.ts';
import { createGoogleProvider, GOOGLE_HOSTS } from './google.ts';
import { checkEndpoint, createIdentityHttp, type IdentityHttp } from './http.ts';
import { createOidcProvider } from './oidc.ts';
import type { IdentityProvider } from './types.ts';

/** Every identity setting. Client secrets are environment variables or Worker secrets, never `vars`. */
export const IDENTITY_ENV_KEYS = [
  'MB_GOOGLE_CLIENT_ID',
  'MB_GOOGLE_CLIENT_SECRET',
  'MB_GOOGLE_HOSTED_DOMAIN',
  'MB_GITHUB_CLIENT_ID',
  'MB_GITHUB_CLIENT_SECRET',
  'MB_OIDC_ISSUER',
  'MB_OIDC_CLIENT_ID',
  'MB_OIDC_CLIENT_SECRET',
  'MB_OIDC_LABEL',
  'MB_OIDC_SCOPES',
  'MB_CF_ACCESS_TEAM',
  'MB_CF_ACCESS_AUD',
  'MB_LOGIN_ALLOW_DOMAINS',
  'MB_SESSION_IDLE_MINUTES',
  'MB_SESSION_MAX_HOURS',
  'MB_REAUTH_REQUIRE_PROOF',
  'MB_LOGIN_REQUIRE_AMR',
  'MB_LOGIN_REQUIRE_ACR',
] as const;

export type IdentityEnv = Readonly<Record<string, string | undefined>>;

export type ProviderSettings =
  | {
      readonly kind: 'google';
      readonly clientId: string;
      readonly clientSecret: Secret;
      readonly hostedDomain?: string;
    }
  | { readonly kind: 'github'; readonly clientId: string; readonly clientSecret: Secret }
  | {
      readonly kind: 'oidc';
      readonly label: string;
      readonly issuer: string;
      readonly clientId: string;
      readonly clientSecret: Secret;
      readonly scopes: readonly string[];
    }
  | { readonly kind: 'cf-access'; readonly team: string; readonly audience: string };

export interface IdentityConfig {
  /** The enabled providers, in sign-in page order. Empty: no sign-in configured. */
  readonly providers: readonly ProviderSettings[];
  /** Email domains (lower-case) whose verified sign-ins are provisioned as members. */
  readonly allowDomains: readonly string[];
  /** A session ends after this long without a request. */
  readonly sessionIdleMs: number;
  /** A session ends this long after sign-in, whatever the activity. */
  readonly sessionMaxMs: number;
  /** Sensitive actions need a sign-in time the provider states (ADR-0039). */
  readonly requireProvenReauth: boolean;
  /** A sign-in must carry one of these `amr` values; empty: not checked. */
  readonly requireAmr: readonly string[];
  /** A sign-in must carry one of these `acr` values; empty: not checked. */
  readonly requireAcr: readonly string[];
}

export const DEFAULT_SESSION_IDLE_MINUTES = 30;
export const DEFAULT_SESSION_MAX_HOURS = 12;

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const CLIENT_ID_RE = /^[\x21-\x7e]{1,512}$/;
export const DEFAULT_OIDC_SCOPES: readonly string[] = ['openid', 'email', 'profile'];

const get = (env: IdentityEnv, name: string): string | undefined => {
  const v = env[name]?.trim();
  return v === undefined || v === '' ? undefined : v;
};

function clientPair(
  env: IdentityEnv,
  idName: string,
  secretName: string,
): { clientId: string; clientSecret: Secret } | undefined {
  const clientId = get(env, idName);
  const secret = get(env, secretName);
  if (clientId === undefined) {
    if (secret !== undefined)
      throw new IdentityConfigError(idName, `${secretName} is set but ${idName} is not.`);
    return undefined;
  }
  if (!CLIENT_ID_RE.test(clientId))
    throw new IdentityConfigError(idName, `${idName} is not a valid client id.`);
  if (secret === undefined)
    throw new IdentityConfigError(secretName, `${idName} is set but its secret ${secretName} is not.`);
  return { clientId, clientSecret: new Secret(secret) };
}

function whole(env: IdentityEnv, name: string, def: number, min: number, max: number): number {
  const v = get(env, name);
  if (v === undefined) return def;
  const n = Number(v);
  if (!/^\d+$/.test(v) || !Number.isSafeInteger(n) || n < min || n > max)
    throw new IdentityConfigError(name, `${name} must be a whole number from ${min} to ${max}.`);
  return n;
}

/** A comma-separated list of claim values; a setting that names none is refused rather than read as off. */
function claimValues(env: IdentityEnv, name: string): readonly string[] {
  const v = get(env, name);
  if (v === undefined) return [];
  const values = v
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  if (values.length === 0 || values.some((s) => !/^[\x21-\x7e]{1,200}$/.test(s)))
    throw new IdentityConfigError(name, `${name} must be a comma-separated list of claim values.`);
  return Object.freeze(values);
}

/**
 * Reads the identity settings. A provider whose variables are half there (an id without its secret, an issuer
 * without a client id) throws `IdentityConfigError` naming the missing variable. `testMode` (`MB_TEST_MODE`) allows
 * an `http:` issuer on a loopback address. No provider enabled is not an error: `providers` is empty.
 */
export function parseIdentityConfig(
  env: IdentityEnv,
  options: { readonly testMode: boolean },
): IdentityConfig {
  const providers: ProviderSettings[] = [];

  const google = clientPair(env, 'MB_GOOGLE_CLIENT_ID', 'MB_GOOGLE_CLIENT_SECRET');
  const hd = get(env, 'MB_GOOGLE_HOSTED_DOMAIN')?.toLowerCase();
  if (google) {
    if (hd !== undefined && !DOMAIN_RE.test(hd))
      throw new IdentityConfigError(
        'MB_GOOGLE_HOSTED_DOMAIN',
        'MB_GOOGLE_HOSTED_DOMAIN is not a domain name.',
      );
    providers.push({ kind: 'google', ...google, ...(hd === undefined ? {} : { hostedDomain: hd }) });
  } else if (hd !== undefined) {
    throw new IdentityConfigError(
      'MB_GOOGLE_CLIENT_ID',
      'MB_GOOGLE_HOSTED_DOMAIN is set but MB_GOOGLE_CLIENT_ID is not.',
    );
  }

  const github = clientPair(env, 'MB_GITHUB_CLIENT_ID', 'MB_GITHUB_CLIENT_SECRET');
  if (github) providers.push({ kind: 'github', ...github });

  const oidc = clientPair(env, 'MB_OIDC_CLIENT_ID', 'MB_OIDC_CLIENT_SECRET');
  const issuerRaw = get(env, 'MB_OIDC_ISSUER');
  if (oidc || issuerRaw !== undefined) {
    if (!oidc)
      throw new IdentityConfigError(
        'MB_OIDC_CLIENT_ID',
        'MB_OIDC_ISSUER is set but MB_OIDC_CLIENT_ID is not.',
      );
    if (issuerRaw === undefined)
      throw new IdentityConfigError('MB_OIDC_ISSUER', 'MB_OIDC_CLIENT_ID is set but MB_OIDC_ISSUER is not.');
    const issuerUrl = checkEndpoint(issuerRaw, options.testMode);
    if (issuerUrl === null || issuerUrl.search !== '')
      throw new IdentityConfigError(
        'MB_OIDC_ISSUER',
        'MB_OIDC_ISSUER must be the https issuer URL (http only for a loopback address in test mode).',
      );
    const scopes = get(env, 'MB_OIDC_SCOPES')
      ?.split(/[\s,]+/)
      .filter((s) => s !== '');
    if (
      scopes !== undefined &&
      (!scopes.includes('openid') || scopes.some((s) => !/^[\x21-\x7e]{1,100}$/.test(s)))
    )
      throw new IdentityConfigError('MB_OIDC_SCOPES', 'MB_OIDC_SCOPES must list scopes and include openid.');
    const label = (get(env, 'MB_OIDC_LABEL') ?? 'Single sign-on').replace(/\p{Cc}/gu, ' ').slice(0, 60);
    // The configured string is the issuer identifier, compared exactly with discovery and tokens.
    providers.push({
      kind: 'oidc',
      label,
      issuer: issuerRaw,
      ...oidc,
      scopes: scopes ?? DEFAULT_OIDC_SCOPES,
    });
  } else if (get(env, 'MB_OIDC_LABEL') !== undefined || get(env, 'MB_OIDC_SCOPES') !== undefined) {
    throw new IdentityConfigError(
      'MB_OIDC_ISSUER',
      'MB_OIDC_LABEL or MB_OIDC_SCOPES is set but MB_OIDC_ISSUER is not.',
    );
  }

  const team = get(env, 'MB_CF_ACCESS_TEAM');
  const aud = get(env, 'MB_CF_ACCESS_AUD');
  if (team !== undefined || aud !== undefined) {
    if (team === undefined || normalizeAccessTeam(team) === null)
      throw new IdentityConfigError(
        'MB_CF_ACCESS_TEAM',
        'MB_CF_ACCESS_TEAM must be your Zero Trust team name (or <team>.cloudflareaccess.com) when MB_CF_ACCESS_AUD is set.',
      );
    if (aud === undefined || !isAccessAudience(aud))
      throw new IdentityConfigError(
        'MB_CF_ACCESS_AUD',
        "MB_CF_ACCESS_AUD must be the Access application's Application Audience (AUD) tag.",
      );
    providers.push({ kind: 'cf-access', team: normalizeAccessTeam(team) as string, audience: aud });
  }

  const allowDomains = (get(env, 'MB_LOGIN_ALLOW_DOMAINS') ?? '')
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
    .filter((d) => d !== '');
  for (const d of allowDomains)
    if (!DOMAIN_RE.test(d))
      throw new IdentityConfigError(
        'MB_LOGIN_ALLOW_DOMAINS',
        'MB_LOGIN_ALLOW_DOMAINS must be a comma-separated list of domain names such as example.com.',
      );
  if (allowDomains.length > 0 && providers.length === 0)
    throw new IdentityConfigError(
      'MB_LOGIN_ALLOW_DOMAINS',
      'MB_LOGIN_ALLOW_DOMAINS is set but no sign-in provider is configured.',
    );

  const idle = whole(env, 'MB_SESSION_IDLE_MINUTES', DEFAULT_SESSION_IDLE_MINUTES, 5, 1440);
  const max = whole(env, 'MB_SESSION_MAX_HOURS', DEFAULT_SESSION_MAX_HOURS, 1, 168);
  if (idle > max * 60)
    throw new IdentityConfigError(
      'MB_SESSION_IDLE_MINUTES',
      'MB_SESSION_IDLE_MINUTES must not be longer than MB_SESSION_MAX_HOURS.',
    );
  const proof = get(env, 'MB_REAUTH_REQUIRE_PROOF') ?? 'false';
  if (proof !== 'true' && proof !== 'false')
    throw new IdentityConfigError(
      'MB_REAUTH_REQUIRE_PROOF',
      'MB_REAUTH_REQUIRE_PROOF must be true or false.',
    );
  return Object.freeze({
    requireProvenReauth: proof === 'true',
    requireAmr: claimValues(env, 'MB_LOGIN_REQUIRE_AMR'),
    requireAcr: claimValues(env, 'MB_LOGIN_REQUIRE_ACR'),
    providers: Object.freeze(providers),
    allowDomains: Object.freeze(allowDomains),
    sessionIdleMs: idle * 60_000,
    sessionMaxMs: max * 3_600_000,
  });
}

/** The hosts the enabled providers may be called at (the generic provider's discovery adds its own at run time). */
export function providerHosts(config: IdentityConfig): string[] {
  const out: string[] = [];
  for (const p of config.providers) {
    if (p.kind === 'google') out.push(...GOOGLE_HOSTS);
    else if (p.kind === 'github') out.push(...GITHUB_HOSTS);
    else if (p.kind === 'oidc') out.push(new URL(p.issuer).host);
    else out.push(`${p.team}.cloudflareaccess.com`);
  }
  return out;
}

export interface IdentityRuntime {
  /** The enabled providers, in sign-in page order. */
  readonly providers: readonly IdentityProvider[];
  readonly http: IdentityHttp;
}

/** Builds the providers of `config` over one identity fetch. `fetch` reaches the providers (a test's fake, or the platform's). */
export function createIdentityRuntime(
  config: IdentityConfig,
  deps: {
    readonly fetch: FetchLike;
    readonly clock?: Clock;
    readonly testMode: boolean;
    readonly resolvesToPrivate?: (hostname: string) => Promise<boolean>;
    readonly timeoutMs?: number;
  },
): IdentityRuntime {
  const http = createIdentityHttp({
    fetch: deps.fetch,
    allowLoopbackHttp: deps.testMode,
    hosts: providerHosts(config),
    ...(deps.resolvesToPrivate === undefined ? {} : { resolvesToPrivate: deps.resolvesToPrivate }),
    ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }),
  });
  const clock = deps.clock === undefined ? {} : { clock: deps.clock };
  const providers = config.providers.map((p): IdentityProvider => {
    switch (p.kind) {
      case 'google':
        return createGoogleProvider({
          clientId: p.clientId,
          clientSecret: p.clientSecret,
          ...(p.hostedDomain === undefined ? {} : { hostedDomain: p.hostedDomain }),
          http,
          ...(config.requireAmr.length === 0 ? {} : { requestAmr: true }),
          ...clock,
        });
      case 'github':
        return createGitHubProvider({ clientId: p.clientId, clientSecret: p.clientSecret, http });
      case 'oidc':
        return createOidcProvider({
          id: 'oidc',
          label: p.label,
          issuer: p.issuer,
          clientId: p.clientId,
          clientSecret: p.clientSecret,
          scopes: p.scopes,
          http,
          allowDiscoveredHosts: true,
          bindIssuer: true,
          // Asks the provider for the required context class (OIDC Core 3.1.2.1); the answer is what is checked.
          ...(config.requireAcr.length === 0
            ? {}
            : { authParams: { acr_values: config.requireAcr.join(' ') } }),
          ...clock,
        });
      default:
        return createCloudflareAccessProvider({ team: p.team, audience: p.audience, http, ...clock });
    }
  });
  return { providers, http };
}
