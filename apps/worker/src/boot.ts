// SPDX-License-Identifier: Apache-2.0
// Boot of one isolate (P3-01): settings, master key, D1 storage, migrations, then the Hono app, built once and kept for
// every later request of the isolate. Only completed values are kept between requests: never a pending promise, which
// a request other than its creator cannot await on Workers (L-201). A request that arrives while another request of
// the same isolate is booting waits for the result by polling a plain field (its own timers, in its own context), then
// boots by itself if none came. A failed boot is remembered with a growing pause, so a broken configuration costs one
// attempt per pause and not one per request.
import { assuranceWarnings, KeyError, type Keyring, loadKeyring } from '@mirakl-bridge/auth';
import {
  createLogger,
  createOtlpExporter,
  type Logger,
  newTelemetryTally,
  redact,
  systemClock,
  type TelemetrySettings,
  type TelemetrySource,
  webCryptoRandom,
} from '@mirakl-bridge/core';
import { type AppDeps, auditLogLine, createApp } from '@mirakl-bridge/http-app';
import type { Storage } from '@mirakl-bridge/storage';
import { type D1DriverOptions, openD1Storage } from '@mirakl-bridge/storage-d1';
import { cacheApiTier } from './cache.ts';
import { parseWorkerEnv, type WorkerConfig, WorkerConfigError, type WorkerEnv } from './env.ts';
import { durableGateStore, isLimiterNamespace, LIMITER_BINDING } from './limiter.ts';
import { optionalShares } from './plans.ts';

export interface WorkerRuntime {
  readonly config: WorkerConfig;
  readonly deps: AppDeps;
  readonly storage: Storage;
  readonly keyring: Keyring;
  readonly logger: Logger;
  readonly app: { fetch(request: Request, env?: unknown, ctx?: unknown): Response | Promise<Response> };
}

/** Test and benchmark hooks; production passes none. */
export interface BootOptions {
  /** Outbound fetch for Mirakl; defaults to the platform's `fetch`. */
  readonly fetch?: AppDeps['fetch'];
  /** Fetch that reaches the identity providers; defaults to the platform's `fetch`. */
  readonly identityFetch?: AppDeps['fetch'];
  /** Fetch that reaches the telemetry collector (ADR-0029); defaults to the platform's `fetch`. */
  readonly telemetryFetch?: AppDeps['fetch'];
  readonly onUsage?: D1DriverOptions['onUsage'];
  readonly logger?: Logger;
  readonly clock?: AppDeps['clock'];
}

/**
 * The client address Cloudflare sets on every request that arrives through its edge (workers.dev or a custom domain);
 * a client's own value is overwritten there. It is absent when the zone removes visitor IP headers, and a Worker that
 * calls this one through a service binding sets its own headers: then the auth-failure limit has no address and
 * never blocks (ADR-0019).
 */
export function cfConnectingIp(request: Request): string | undefined {
  const v = request.headers.get('cf-connecting-ip');
  return v === null || v.trim() === '' ? undefined : v.trim();
}

/**
 * Self-monitoring on Workers (ADR-0029): a new exporter for each request, so nothing recorded outlives its request;
 * the isolate keeps only counters (what was dropped). Delta temporality, sent with `waitUntil`.
 */
function requestTelemetry(
  settings: TelemetrySettings,
  host: { fetch: AppDeps['fetch']; clock: AppDeps['clock']; logger: Logger },
): TelemetrySource {
  const tally = newTelemetryTally();
  return {
    scope() {
      const exporter = createOtlpExporter({
        ...host,
        settings,
        tally,
        random: webCryptoRandom,
        host: 'worker',
        temporality: 'delta',
      });
      return { observer: exporter.observer, done: () => exporter.flush() };
    },
  };
}

/** Boots a runtime from the environment. Throws `WorkerConfigError` (safe to log) or the storage's own error. */
export async function bootRuntime(env: WorkerEnv, options: BootOptions = {}): Promise<WorkerRuntime> {
  const config = parseWorkerEnv(env);
  const logger = options.logger ?? createLogger({ level: config.logLevel });
  if (env.DB === undefined)
    throw new WorkerConfigError(
      'The D1 binding "DB" is missing. Bind a D1 database as DB in the Worker configuration.',
    );
  if (config.masterKey === undefined)
    throw new WorkerConfigError(
      'MB_MASTER_KEY is not set. Store it as a secret: wrangler secret put MB_MASTER_KEY (cf:setup does it for you).',
    );
  let keyring: Keyring;
  try {
    keyring = await loadKeyring({
      current: config.masterKey,
      ...(config.masterKeyPrevious === undefined ? {} : { previous: config.masterKeyPrevious }),
    });
  } catch (error) {
    // The hint names variables; the message never holds key material.
    if (error instanceof KeyError) throw new WorkerConfigError(`${error.message} ${error.hint}`);
    throw error;
  }
  const storage = openD1Storage(env.DB, {
    ...(options.onUsage === undefined ? {} : { onUsage: options.onUsage }),
    // Its own logger: the copy does not depend on MB_LOG_LEVEL.
    ...(config.auditLog ? { onAudit: auditLogLine(createLogger({ level: 'info' })) } : {}),
  });
  try {
    await storage.migrate();
  } catch (error) {
    if (error instanceof Error && /newer than this server/.test(error.message))
      throw new WorkerConfigError(
        'The D1 database was written by a newer version of mirakl-bridge. Deploy that version or a newer one.',
      );
    throw error;
  }
  const platformFetch: AppDeps['fetch'] = (url, init) => fetch(url, init);
  let warnedNoAddress = false;
  const clientAddress = (request: Request): string | undefined => {
    const address = cfConnectingIp(request);
    if (address === undefined && !warnedNoAddress) {
      warnedNoAddress = true;
      logger.warn(
        'a request arrived without CF-Connecting-IP: the authentication-failure limit cannot block by address (is "Remove visitor IP headers" on, or is this Worker called through a service binding?)',
      );
    }
    return address;
  };
  const limiter = env[LIMITER_BINDING];
  const exactLimiter = isLimiterNamespace(limiter) ? limiter : undefined;
  // Optional work shares the subrequests the plan leaves spare: telemetry first, the shared cache the rest (ADR-0029).
  const shares = optionalShares(config.plan, config.telemetry?.signals);
  const telemetry =
    config.telemetry === undefined ? undefined : { ...config.telemetry, signals: shares.telemetrySignals };
  const unsent = config.telemetry?.signals.filter((s) => !shares.telemetrySignals.includes(s)) ?? [];
  if (unsent.length > 0)
    logger.warn(
      `MB_PLAN=${config.plan.name} has room for ${shares.telemetrySignals.length} telemetry exports per request: ${unsent.join(', ')} not sent`,
    );
  const sharedCache = config.app.cache === true ? cacheApiTier(config.app.publicUrl, shares) : undefined;
  if (sharedCache !== undefined && new URL(config.app.publicUrl).hostname.endsWith('.workers.dev'))
    logger.info(
      'MB_CACHE is on: the Cache API does nothing on a workers.dev address, so answers are cached in each isolate only',
    );
  const deps: AppDeps = {
    storage,
    keyring,
    config: config.app,
    fetch: options.fetch ?? platformFetch,
    identityFetch: options.identityFetch ?? platformFetch,
    clock: options.clock ?? systemClock,
    random: webCryptoRandom,
    logger,
    ...(config.endpointOverride === undefined ? {} : { endpointOverride: config.endpointOverride }),
    clientAddress,
    queueAcrossRequests: false,
    ...(telemetry === undefined
      ? {}
      : {
          telemetry: requestTelemetry(telemetry, {
            fetch: options.telemetryFetch ?? platformFetch,
            clock: options.clock ?? systemClock,
            logger,
          }),
        }),
    ...(sharedCache === undefined ? {} : { sharedCache }),
    // A cancelled invocation may never release its lease: let it expire soon after one upstream request could end.
    // Waiting requests poll D1 every 300 ms (each pass is a few queries) for at most 3 s.
    gate: { leaseTtlMs: config.app.limits.requestTimeoutMs + 15_000, pollMs: 300, maxWaitMs: 3_000 },
    ...(exactLimiter === undefined ? {} : { gateStore: durableGateStore(exactLimiter) }),
  };
  const app = createApp(deps);
  if (exactLimiter !== undefined)
    logger.info('the exact limiter is on: per-credential gate state lives in Durable Objects, not D1');
  if (config.app.testMode)
    logger.warn('MB_TEST_MODE is on: loopback instances are allowed. Never use this in production.');
  if (config.app.identity !== undefined)
    for (const warning of assuranceWarnings(config.app.identity)) logger.warn(warning);
  return { config, deps, storage, keyring, logger, app };
}

/** First pause after a failed boot, and the longest one. */
export const BOOT_BACKOFF_MS = 1_000;
export const BOOT_BACKOFF_MAX_MS = 60_000;
/** How long a request waits for another request's boot before booting by itself, and how often it looks. */
export const BOOT_WAIT_MS = 2_000;
const BOOT_POLL_MS = 25;

export type BootState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'booting'; readonly since: number; readonly attempt: number }
  | { readonly kind: 'ready'; readonly runtime: WorkerRuntime }
  | { readonly kind: 'failed'; readonly until: number; readonly pause: number; readonly message: string };

export type BootResult =
  | { readonly ok: true; readonly runtime: WorkerRuntime }
  | { readonly ok: false; readonly retryAfterMs: number };

/**
 * The boot state of one isolate. Holds completed values and plain fields only: `get()` never hands a request a promise
 * another request made. Created once per module instance (one per isolate) by index.ts.
 */
export class IsolateBoot {
  #state: BootState = { kind: 'idle' };
  /** Increases with every boot attempt: only the newest attempt may set the state (a late, stale one must not). */
  #attempts = 0;
  readonly #boot: (env: WorkerEnv) => Promise<WorkerRuntime>;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #log: (message: string) => void;

  constructor(
    boot: (env: WorkerEnv) => Promise<WorkerRuntime>,
    options: {
      readonly now?: () => number;
      readonly sleep?: (ms: number) => Promise<void>;
      readonly log?: (message: string) => void;
    } = {},
  ) {
    this.#boot = boot;
    this.#now = options.now ?? (() => Date.now());
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#log = options.log ?? ((message) => console.error(message));
  }

  get state(): BootState {
    return this.#state;
  }

  async get(env: WorkerEnv): Promise<BootResult> {
    // Another request of this isolate is booting: look at the field until it settles (no shared promise). A boot older
    // than the wait is treated as lost (its request may have been cancelled), and this request boots by itself.
    for (;;) {
      const s = this.#state;
      if (s.kind !== 'booting' || this.#now() >= s.since + BOOT_WAIT_MS) break;
      await this.#sleep(BOOT_POLL_MS);
    }
    const state = this.#state;
    if (state.kind === 'ready') return { ok: true, runtime: state.runtime };
    const now = this.#now();
    if (state.kind === 'failed' && now < state.until) return { ok: false, retryAfterMs: state.until - now };
    const pause = state.kind === 'failed' ? Math.min(state.pause * 2, BOOT_BACKOFF_MAX_MS) : BOOT_BACKOFF_MS;
    const attempt = ++this.#attempts;
    this.#state = { kind: 'booting', since: now, attempt };
    const current = (): boolean => this.#attempts === attempt;
    try {
      const runtime = await this.#boot(env);
      if (current()) this.#state = { kind: 'ready', runtime };
      return { ok: true, runtime };
    } catch (error) {
      // A configuration message names settings only. Any other error's text goes through the log redaction (D1 errors
      // name tables and constraints, not bound values) and is cut short.
      const detail =
        error instanceof Error ? `${error.name}: ${redact(error.message).slice(0, 300)}` : 'error';
      const message =
        error instanceof WorkerConfigError
          ? error.message
          : `the Worker could not start (${detail}); check the D1 binding and the deployment`;
      if (current()) this.#state = { kind: 'failed', until: this.#now() + pause, pause, message };
      this.#log(
        JSON.stringify({ ts: new Date().toISOString(), level: 'error', msg: `boot failed: ${message}` }),
      );
      return { ok: false, retryAfterMs: pause };
    }
  }
}
