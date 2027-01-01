// SPDX-License-Identifier: Apache-2.0
// What the host (the `serve` command on Node, the Worker in Phase 3) hands the app. The app keeps no module state:
// everything a request needs comes from here or from storage (ADR-0005, AGENTS.md rule 3).
import type { IdentityConfig, Keyring } from '@mirakl-bridge/auth';
import type {
  Clock,
  FetchLike,
  GatePolicy,
  GateStore,
  Limits,
  Logger,
  Random,
  RoleBackofficeLinks,
  SharedCacheTier,
  TelemetrySource,
} from '@mirakl-bridge/core';
import type { Storage } from '@mirakl-bridge/storage';
import type { AuthPages } from './panel/pages.ts';
import type { HostedTasks } from './tasks.ts';

/** Per-person and per-device request limits of this server (P2-07), per minute. */
export interface RateLimits {
  /** MCP requests per user per minute, across their devices. */
  readonly perUserPerMinute: number;
  /** MCP requests per device token per minute. */
  readonly perDevicePerMinute: number;
  /** Admin API requests per admin token per minute. */
  readonly perAdminPerMinute: number;
  /** Requests refused for authentication per client address per minute before further attempts are refused. */
  readonly authFailuresPerMinute: number;
}

export interface AppConfig {
  /** `MB_PUBLIC_URL`: the origin clients use. Drives the Host/Origin checks and HSTS (https only). */
  readonly publicUrl: string;
  /** `MB_PASS_THROUGH`: pass-through workspaces are served (P2-14). */
  readonly passThrough: boolean;
  /** `MB_TEST_MODE`: loopback instances allowed (tests only). */
  readonly testMode: boolean;
  /** `MB_ALLOWED_INSTANCE_DOMAINS` (P2-15). */
  readonly allowedInstanceDomains: readonly string[];
  /** `MB_ALLOW_PRIVATE_ADDRESSES` (P2-15). */
  readonly allowPrivateAddresses: boolean;
  /** Per-call limits handed to core (ADR-0009). */
  readonly limits: Limits;
  /** Why `limits.callBudget` is what it is, named by `whoami` next to the tools it hides (the Worker's plan preset). */
  readonly budgetReason?: string;
  /** Upstream requests in flight per credential, across processes (P2-07). */
  readonly concurrency: number;
  /** Largest request body accepted, in bytes. */
  readonly maxRequestBytes: number;
  /** Time limit of one HTTP request, in milliseconds. */
  readonly requestTimeoutMs: number;
  readonly rateLimits: RateLimits;
  /** `MB_AUDIT_RETENTION_DAYS`. */
  readonly auditRetentionDays: number;
  /**
   * Sign-in of the admin panel (ADR-0022): the enabled identity providers, the domain allow-list and the session
   * limits. Absent, or with no provider: the panel answers "no sign-in is configured" and nobody can sign in.
   */
  readonly identity?: IdentityConfig;
  /**
   * OAuth for MCP clients (ADR-0023). Served only when this is enabled AND `identity` has at least one provider.
   * Absent: off.
   */
  readonly oauth?: OAuthConfig;
  /** `MB_PUBLIC_CATALOGUE` (ADR-0032): the unauthenticated, list-only endpoint `/catalogue/mcp`. Absent: off. */
  readonly publicCatalogue?: boolean;
  /** `MB_BACKOFFICE_LINKS` (ADR-0026): back-office path templates by role, for every workspace. Absent: no links. */
  readonly backofficeLinks?: RoleBackofficeLinks;
  /** Opt-in writes (ADR-0024). Absent: off, with the default limits. */
  readonly writes?: WritesConfig;
  /** `MB_CACHE` (ADR-0025): the query cache. Absent: off. */
  readonly cache?: boolean;
  /** `MB_VIEWS` (ADR-0033): offer MCP Apps views to clients that declare the extension. Absent: off. */
  readonly views?: boolean;
  /** `MB_OUTPUT_SCHEMAS` (ADR-0042): send the tools' output schemas in `tools/list`. Absent: off. */
  readonly outputSchemas?: boolean;
}

export const DEFAULT_WRITE_LIMIT_GRANT = 20;
export const DEFAULT_WRITE_LIMIT_DEPLOYMENT = 200;
export const DEFAULT_WRITE_PRICE_CHANGE_PCT = 20;

/** `MB_WRITES`, `MB_WRITES_EXPERIMENTAL`, `MB_WRITE_LIMIT_GRANT`, `MB_WRITE_LIMIT_DEPLOYMENT`, `MB_WRITE_PRICE_CHANGE_PCT`. */
export interface WritesConfig {
  /** `MB_WRITES` (default false): the deployment allows writes at all. */
  readonly enabled: boolean;
  /** `MB_WRITES_EXPERIMENTAL` (default false): the deployment accepts that writes are unverified (needed while they are). */
  readonly experimental: boolean;
  /** `MB_WRITE_LIMIT_GRANT` (default 20): approved writes per grant per day. */
  readonly limitPerGrant: number;
  /** `MB_WRITE_LIMIT_DEPLOYMENT` (default 200): approved writes per deployment per day. */
  readonly limitPerDeployment: number;
  /**
   * Host ceiling for the declared cost of a write tool (the Worker's plan: a write adds D1 queries to the call). Write
   * tools that may cost more are not served and `whoami` names them with the tools the budget hides. Absent: none.
   */
  readonly maxCost?: number;
  /** `MB_WRITE_PRICE_CHANGE_PCT` (default 20): a larger price change needs its own confirmation. */
  readonly priceChangePct: number;
  /** `MB_WRITE_CARRIER_DOMAINS` (ADR-0036): domains a tracking page may be on. Absent or empty: any. */
  readonly carrierDomains?: readonly string[];
}

/** Both deployment switches of ADR-0024 are on. */
export function deploymentWrites(config: AppConfig): boolean {
  return config.writes?.enabled === true && config.writes.experimental === true;
}

/** `MB_OAUTH` and `MB_OAUTH_CLIENT_HOSTS` (ADR-0023). */
export interface OAuthConfig {
  /** `MB_OAUTH` (default true). */
  readonly enabled: boolean;
  /** `MB_OAUTH_CLIENT_HOSTS`: CIMD host patterns (`example.com`, `*.example.com`); empty allows any public host. */
  readonly clientHosts: readonly string[];
}

export interface AppDeps {
  readonly storage: Storage;
  readonly keyring: Keyring;
  readonly config: AppConfig;
  /** Outbound fetch for Mirakl (core `outboundFetch` or a test fake); redirects are never followed. */
  readonly fetch: FetchLike;
  readonly clock: Clock;
  readonly random: Random;
  readonly logger: Logger;
  /** Self-monitoring (ADR-0029), when the host has it on. Absent: nothing is recorded or sent. */
  readonly telemetry?: TelemetrySource;
  /** Test only: every upstream request goes to this loopback endpoint (core `isLoopbackEndpoint`; needs testMode). */
  readonly endpointOverride?: string;
  /**
   * Host hook for P2-15: resolves an instance host and reports whether any address is private (the Node host uses
   * DNS; core has none). Absent: only literal addresses are checked.
   */
  readonly resolvesToPrivate?: (hostname: string) => Promise<boolean>;
  /**
   * Host hook: the address of the real client, for the auth-failure limit. Node: the socket's remote address, or, when
   * the socket belongs to a configured trusted proxy (`MB_TRUSTED_PROXIES`), the client that proxy reports; Workers:
   * the `CF-Connecting-IP` header. Never read from a forwarding header the host does not control.
   *
   * Contract: return `undefined` when there is no real client address to give (a proxy the host does not trust, a
   * request that did not arrive from the network). The app also ignores a loopback, private, link-local or
   * unspecified address as "not a real client" (`clientBucket` in security.ts): the failure limit then never blocks,
   * because a shared bucket would let one client lock everyone out; it only throttles the audit rows of refusals
   * (one per minute). IPv6 clients are bucketed by /64. One exception: the admin and panel sign-in limit
   * (`failureBucket`) also counts a private address the host gives, one by one. Nothing else keys a lock-out on an
   * address.
   */
  readonly clientAddress?: (request: Request, env: unknown) => string | undefined;
  /**
   * Host hook (ADR-0038): a proxy the host trusts says the client sent this request over plain http. Never true on the
   * word of anyone else, and false when the proxy says nothing. Refused when the public URL is https. Absent: never.
   * The Worker refuses http by its own request URL, before the app.
   */
  readonly reportsPlainHttp?: (request: Request, env: unknown) => boolean;
  /**
   * Host hook: whether a request may wait in an in-process queue until another request's upstream call ends. Node:
   * yes (the default). Workers: no, because a promise must not cross a request boundary (L-201); there every upstream
   * request runs at once and the shared gate's leases in storage keep the per-credential concurrency cap.
   */
  readonly queueAcrossRequests?: boolean;
  /** Host hook (ADR-0025): a store the query cache shares between processes (Workers: the Cache API). */
  readonly sharedCache?: SharedCacheTier;
  /**
   * Host tuning of the shared upstream gate (P2-07). Workers: a lease lives only a little longer than one upstream
   * request, because a cancelled invocation may never release it, and waiting requests poll storage less often.
   */
  readonly gate?: Pick<GatePolicy, 'leaseTtlMs' | 'maxWaitMs' | 'pollMs'>;
  /**
   * Host hook: where the per-credential upstream gate keeps its state (leases, pacing windows, back-off). Default: the
   * storage's limit tables. The Worker's optional exact limiter passes a Durable Object per credential (P3-11). The
   * per-person and per-device limits and the authentication-failure limit always use the storage.
   */
  readonly gateStore?: GateStore;
  /**
   * Host hook: the fetch that reaches the identity providers (their authorization servers, key sets, GitHub's API).
   * Default: the platform's `fetch`. It is wrapped by the identity fetch (https only, enabled provider hosts only, no
   * redirects, 10 seconds, 1 MiB), so this hook never has to enforce those.
   */
  readonly identityFetch?: FetchLike;
  /**
   * Host hook: the fetch that reaches Client ID Metadata Documents (ADR-0023). Default: the platform's `fetch`. It is
   * wrapped by the client-metadata fetch (https only, allowed hosts only, no redirects, 5 seconds, 16 KiB, JSON only).
   */
  readonly clientMetadataFetch?: FetchLike;
  /** Renderer of the sign-in, setup, error and placeholder pages (`packages/admin-ui`); default: plain built-in pages. */
  readonly pages?: AuthPages;
  /**
   * MCP Tasks (ADR-0030, experimental): set only by a host whose process outlives a request (`serve` with MB_TASKS).
   * Absent: tasks are not offered.
   */
  readonly tasks?: HostedTasks;
}
