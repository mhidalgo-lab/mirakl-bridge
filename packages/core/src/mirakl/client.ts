// SPDX-License-Identifier: Apache-2.0
// The single upstream client (ADR-0007, ADR-0009). Created per call: it spends the call's budget, runs under the
// credential's limiter and logs with the call's logger. URLs are built only from operation definitions
// (operations.ts): path segments are checked and encoded, query values typed and encoded by URLSearchParams
// (THREAT_MODEL T6). Redirects are never followed; responses are capped before parsing.
import { type ToolContext, uuidV4 } from '../context.ts';
import { ErrorCode, isMbError, MbError } from '../errors.ts';
import {
  discard,
  readCapped,
  readJsonPrefix,
  retryAfterMs,
  throwIfStopped,
  timeLimitError,
  waitUnlessStopped,
} from '../http/read.ts';
import type { Logger } from '../logger.ts';
import { noRedirects } from '../outbound.ts';
import { noteCacheHit, shopNamesKey } from '../query-cache.ts';
import { redact } from '../redact.ts';
import { recordedFetch } from '../telemetry/record.ts';
import { USER_AGENT, VERSION } from '../version.ts';
import { authorization, credentialDigest, forgetToken } from './auth.ts';
import type { Connection, Role } from './connection.ts';
import { trimTrailingSlashes } from './endpoints.ts';
import { isWriteOperation, type Operation, type ParamSpec } from './operations.ts';

export type QueryValue = string | number | boolean | readonly (string | number)[] | undefined;

/**
 * The body of a write operation (ADR-0024): a JSON document, or `multipart/form-data` with one JSON part named `part`.
 * Its kind must match the operation's declared `body`.
 */
export type WriteBody =
  | { readonly kind: 'json'; readonly value: unknown }
  | { readonly kind: 'multipart'; readonly part: string; readonly value: unknown };

export interface CallInput {
  /** Values for `{name}` segments of the path. */
  readonly path?: Readonly<Record<string, string | number>>;
  /** Query parameters; `undefined` values are left out. */
  readonly query?: Readonly<Record<string, QueryValue>>;
  /** Write operations only (ADR-0024). */
  readonly body?: WriteBody;
}

/** Largest JSON body a write may send. */
export const MAX_WRITE_BODY_BYTES: number = 256 * 1024;
const PART_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;

/** A sanitised upstream message: redacted, truncated, only known fields. Never the raw body. */
export interface UpstreamMessage {
  readonly message: string;
  readonly code?: string;
  readonly field?: string;
}

export interface CallResult<T> {
  readonly data: T;
  readonly attempts: number;
  /** For `text` operations: the response content type (lower case, without parameters). */
  readonly contentType?: string;
  /** For an answer taken from the query cache: when Mirakl gave it, epoch ms. */
  readonly cachedAt?: number;
}

/** Whether an answer is the whole one the operation's cache declaration expects: an object holding its list. */
const holdsList = (data: unknown, list: string): boolean =>
  data !== null && typeof data === 'object' && Array.isArray((data as Record<string, unknown>)[list]);

interface SentResult<T> extends CallResult<T> {
  /** HTTP status of the answer. */
  readonly status: number;
}

export interface ClientOptions {
  readonly sleep?: (ms: number) => Promise<void>;
  /** Jitter source in [0, 1). */
  readonly jitter?: () => number;
  readonly maxAttempts?: number;
  /** Ask Mirakl even when the answer is cached, and do not cache it: a check of the credential itself. */
  readonly fresh?: boolean;
}

export const DEFAULT_MAX_ATTEMPTS = 3;
const BACKOFF_BASE_MS = 250;
const BACKOFF_CAP_MS = 4_000;
/** A server asking us to wait longer than this ends the call instead. */
const MAX_RETRY_AFTER_MS = 10_000;
const MAX_MESSAGE_CHARS = 500;
const MAX_MESSAGES = 10;
const MAX_LIST_ITEMS = 100;
const MAX_VALUE_CHARS = 256;

// `.` and `..` alone would be resolved as path navigation by URL parsing.
const PATH_VALUE_RE = /^(?!\.{1,2}$)[A-Za-z0-9_.:-]{1,128}$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point.
const LIST_ITEM_RE = /^[^,\u0000-\u001F\u007F]{1,128}$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point.
const CONTROL_RE = /[\u0000-\u001F\u007F]/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * A value that passed `DATETIME_RE` as a full RFC 3339 date-time: a date alone is its first instant in UTC, missing
 * seconds are zero, no zone is UTC, and an offset gets its colon.
 */
export function fullDateTime(value: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2})(:\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(value);
  if (m === null) return value;
  const zone = (m[4] ?? 'Z').replace(/^([+-]\d{2})(\d{2})$/, '$1:$2');
  return `${m[1]}T${m[2] ?? '00:00'}${m[3] ?? ':00'}${zone}`;
}

const bad = (op: Operation, what: string) =>
  new MbError(ErrorCode.InputInvalid, `A value for ${op.code} is not valid: ${what}.`, {
    hint: 'Check identifiers (no commas or control characters), dates (ISO 8601, e.g. 2026-01-31T00:00:00Z) and list sizes (at most 100).',
  });

function encodeValue(op: Operation, name: string, spec: ParamSpec, value: QueryValue): string[] {
  if (value === undefined) return [];
  switch (spec.type) {
    case 'int':
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
        throw bad(op, `${name} must be a whole number`);
      return [String(value)];
    case 'bool':
      if (typeof value !== 'boolean') throw bad(op, `${name} must be true or false`);
      return [String(value)];
    case 'datetime':
    case 'instant':
      if (typeof value !== 'string' || !DATETIME_RE.test(value))
        throw bad(op, `${name} must be an ISO 8601 date-time`);
      return [spec.type === 'instant' ? fullDateTime(value) : value];
    case 'string':
      if (
        typeof value !== 'string' ||
        value.length === 0 ||
        value.length > MAX_VALUE_CHARS ||
        CONTROL_RE.test(value)
      )
        throw bad(op, `${name} must be a short single-line text`);
      return [value];
    case 'csv':
    case 'multi': {
      if (!Array.isArray(value) || value.length === 0 || value.length > MAX_LIST_ITEMS)
        throw bad(op, `${name} must be a list of 1 to ${MAX_LIST_ITEMS} values`);
      const items = value.map(String);
      if (items.some((i) => !LIST_ITEM_RE.test(i)))
        throw bad(op, `${name} has an empty, too long or comma-containing value`);
      return spec.type === 'csv' ? [items.join(',')] : items;
    }
  }
}

/** One value as a path segment, encoded; undefined when it may not be part of a path. */
export function encodePathValue(value: string): string | undefined {
  return PATH_VALUE_RE.test(value) ? encodeURIComponent(value) : undefined;
}

/**
 * The full request URL for an operation. Refuses parameters the operation does not define (a programming error) and
 * parameters the connection's role may not send (MB_ROLE_UNSUPPORTED).
 */
export function buildUrl(base: string, op: Operation, role: Role, input: CallInput = {}): string {
  if (!op.roles.includes(role)) {
    throw new MbError(ErrorCode.RoleUnsupported, `${op.code} is not available with a ${role} credential.`, {
      hint: `Use a connection with the ${op.roles.join(' or ')} role (run whoami to see the configured connections).`,
    });
  }
  const path = op.path.replace(/\{([a-z_]+)\}/g, (_m, name: string) => {
    const v = input.path?.[name];
    if (v === undefined) throw new Error(`${op.code}: missing path parameter ${name}`);
    const encoded = encodePathValue(String(v));
    if (encoded === undefined)
      throw bad(op, `${name} must be letters, digits, dot, colon, dash or underscore`);
    return encoded;
  });
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(input.query ?? {})) {
    if (value === undefined) continue;
    const spec = Object.hasOwn(op.params, name) ? op.params[name] : undefined;
    if (spec === undefined)
      throw new Error(`${op.code}: parameter ${name} is not defined for this operation`);
    if (spec.roles !== undefined && !spec.roles.includes(role)) {
      throw new MbError(
        ErrorCode.RoleUnsupported,
        `The ${name} filter of ${op.code} is not available with a ${role} credential.`,
        {
          hint:
            role === 'seller'
              ? 'A seller credential only sees its own shop: leave out filters across shops or commercial orders.'
              : 'This filter only applies to seller credentials.',
        },
      );
    }
    for (const encoded of encodeValue(op, name, spec, value)) params.append(name, encoded);
  }
  const qs = params.toString();
  return `${trimTrailingSlashes(base)}${path}${qs === '' ? '' : `?${qs}`}`;
}

/** Mirakl error bodies: `{message, status}` or `{errors: [{code, field, message}]}` (shapes vary by API). */
export function sanitizeErrorBody(body: unknown): UpstreamMessage[] {
  if (body === null || typeof body !== 'object') return [];
  const obj = body as Record<string, unknown>;
  const clip = (s: string) => redact(s).slice(0, MAX_MESSAGE_CHARS);
  const out: UpstreamMessage[] = [];
  if (typeof obj['message'] === 'string') out.push({ message: clip(obj['message']) });
  if (Array.isArray(obj['errors'])) {
    for (const e of obj['errors'].slice(0, MAX_MESSAGES)) {
      if (e === null || typeof e !== 'object') continue;
      const r = e as Record<string, unknown>;
      out.push({
        message: clip(typeof r['message'] === 'string' ? r['message'] : 'Unknown error'),
        ...(typeof r['code'] === 'string' ? { code: r['code'].slice(0, 64) } : {}),
        ...(typeof r['field'] === 'string' ? { field: r['field'].slice(0, 64) } : {}),
      });
    }
  }
  return out.slice(0, MAX_MESSAGES);
}

type Attempt =
  | { readonly kind: 'ok'; readonly data: unknown; readonly contentType: string; readonly status: number }
  | { readonly kind: 'retry'; readonly error: MbError; readonly retryAfterMs: number | undefined };

/** The base a connection's requests go to: its instance, or the loopback test endpoint (`MB_TEST_ENDPOINT`). */
export function apiBaseFor(ctx: ToolContext, conn: Connection): string {
  return ctx.endpointOverride === undefined
    ? conn.apiBase
    : `${trimTrailingSlashes(ctx.endpointOverride)}/api`;
}

/** The encoded body of a write, checked against the operation's declared kind; undefined for reads and `none`. */
function encodeBody(
  op: Operation,
  body: WriteBody | undefined,
): { body: string | FormData; contentType?: string } | undefined {
  const declared = op.body ?? 'none';
  if (!isWriteOperation(op) || declared === 'none') {
    if (body !== undefined) throw new Error(`${op.code}: this operation takes no body`);
    return undefined;
  }
  if (body === undefined || body.kind !== declared)
    throw new Error(`${op.code}: the body must be ${declared}`);
  const json = JSON.stringify(body.value);
  if (json === undefined || new TextEncoder().encode(json).byteLength > MAX_WRITE_BODY_BYTES) {
    throw new MbError(ErrorCode.InputInvalid, `The change for ${op.code} is too large to send.`, {
      hint: 'Change fewer items in one call.',
    });
  }
  if (body.kind === 'json') return { body: json, contentType: 'application/json' };
  if (!PART_NAME_RE.test(body.part)) throw new Error(`${op.code}: bad multipart part name`);
  const form = new FormData();
  form.append(body.part, new Blob([json], { type: 'application/json' }));
  // fetch sets the multipart content type with its boundary.
  return { body: form };
}

/** A refused credential (401), or a refused shop list (403), also drops the shop names resolved with it. */
function forgetShopNames(ctx: ToolContext, conn: Connection, op: Operation, code: ErrorCode): void {
  if (code !== ErrorCode.UpstreamAuth && !(code === ErrorCode.UpstreamForbidden && op.code === 'S20')) return;
  const base = shopNamesKey(conn.credentialId);
  ctx.services.metadataCache.delete(base);
  ctx.services.metadataCache.deletePrefix(`${base}|`);
}

/**
 * One operation for one connection: from the query cache when the operation allows it and the host has one (ADR-0025),
 * from Mirakl otherwise. A cached answer spends no budget and does not touch the limiter or the gate.
 */
export async function callMirakl<T = unknown>(
  ctx: ToolContext,
  conn: Connection,
  op: Operation,
  input: CallInput = {},
  options: ClientOptions = {},
): Promise<CallResult<T>> {
  const query: Record<string, QueryValue> = { ...(input.query ?? {}) };
  // Seller users with several shops act for the configured shop on every call that takes one.
  if (
    conn.role === 'seller' &&
    conn.shopId !== undefined &&
    op.params['shop_id'] !== undefined &&
    query['shop_id'] === undefined
  )
    query['shop_id'] = conn.shopId;
  if (conn.locale !== undefined && op.params['locale'] !== undefined && query['locale'] === undefined)
    query['locale'] = conn.locale;
  const url = buildUrl(apiBaseFor(ctx, conn), op, conn.role, { ...input, query });
  const encoded = encodeBody(op, input.body);
  const cache = ctx.services.queryCache;
  const call = ctx.cacheUse;
  const policy = op.cache;
  const send = async (): Promise<SentResult<T>> => {
    try {
      return await sendMirakl<T>(ctx, conn, op, url, encoded, options);
    } catch (error) {
      // Access was lost: what was cached under it goes, all of it (401) or this operation's answers (403).
      if (isMbError(error)) forgetShopNames(ctx, conn, op, error.code);
      if (isMbError(error) && error.code === ErrorCode.UpstreamAuth) cache?.revoke(conn.credentialId);
      if (isMbError(error) && error.code === ErrorCode.UpstreamForbidden)
        cache?.revoke(conn.credentialId, op.code);
      throw error;
    }
  };
  if (cache === undefined || call === undefined || policy === undefined || options.fresh === true) {
    const { status: _status, ...result } = await send();
    return result;
  }
  throwIfStopped(ctx.signal);
  // A pass-through caller's answers stay in this process: nothing obtained with their own key is put anywhere else.
  const mayShare = conn.passThrough === true ? { ...policy, shared: false } : policy;
  const key = {
    credentialId: conn.credentialId,
    operationCode: op.code,
    digest: await credentialDigest(conn, [VERSION, conn.credentialId, conn.role, conn.apiBase, op.code, url]),
  };
  // Single flight inside this call only: the promise lives in the call's own state (L-201).
  const running = call.inflight.get(key.digest) as Promise<string> | undefined;
  if (running !== undefined) return { data: JSON.parse(await running) as T, attempts: 0 };
  let attempts = 0;
  let cachedAt: number | undefined;
  const load = async (): Promise<string> => {
    const hit = await cache.get(key, mayShare, call);
    if (hit !== undefined) {
      noteCacheHit(call, hit.storedAt);
      cachedAt = hit.storedAt;
      return hit.json;
    }
    const sent = await send();
    attempts = sent.attempts;
    // Only a whole answer is kept: not an empty, partial or unexpected one, which goes on as it came.
    if (sent.status !== 200 || !holdsList(sent.data, policy.list)) return JSON.stringify(sent.data);
    const json = JSON.stringify(policy.keep === undefined ? sent.data : policy.keep(sent.data));
    await cache.set(key, json, mayShare, call);
    return json;
  };
  const loading = load();
  call.inflight.set(key.digest, loading);
  try {
    const data = JSON.parse(await loading) as T;
    return { data, attempts, ...(cachedAt === undefined ? {} : { cachedAt }) };
  } finally {
    call.inflight.delete(key.digest);
  }
}

/**
 * Sends one request URL. Reads retry only 429, 502, 503, 504 and network failures, at most 3
 * attempts with full-jitter backoff, each attempt spending the call's budget (ADR-0009). Timeouts and 4xx are not
 * retried. **Writes are never retried** (ADR-0024): one attempt, whatever `maxAttempts` says, because Mirakl offers no
 * idempotency key and a lost answer may hide an applied change.
 */
async function sendMirakl<T>(
  ctx: ToolContext,
  conn: Connection,
  op: Operation,
  url: string,
  encoded: ReturnType<typeof encodeBody>,
  options: ClientOptions,
): Promise<SentResult<T>> {
  const maxAttempts = isWriteOperation(op) ? 1 : (options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const jitter = options.jitter ?? Math.random;
  const log = ctx.logger.child({ op: op.code, connection: conn.name });
  const limiter = ctx.services.limiters.for(conn.credentialId);
  const gate = ctx.services.upstreamGate;
  let lastError: MbError | undefined;
  let sent = 0;
  let waited = false;
  // A failure says how many requests went out before it: only a call that sent none may be made again (P9-03).
  const failed = (error: unknown): unknown => {
    if (isMbError(error)) error.requestsSent = sent;
    return error;
  };
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // Retries only happen within budget: when it runs out, report the upstream failure, not the budget.
    if (lastError && !ctx.budget.canSpend()) throw lastError;
    throwIfStopped(ctx.signal);
    const once = (): Promise<Attempt> =>
      limiter.run(async () => {
        // A token exchange passes the gate by itself and gives its slot back before this request takes one.
        const auth = await authorization(ctx, conn);
        // The shared gate (team servers) comes after the in-process slot; a refusal throws before anything is spent.
        const release = await gate?.enter(conn.credentialId, op.code, ctx.callerKey, ctx.signal);
        try {
          throwIfStopped(ctx.signal);
          ctx.budget.spend(1, `Mirakl ${op.code}`);
          sent++;
          return await attemptOnce(ctx, conn, op, url, attempt, log, auth, encoded);
        } finally {
          await release?.();
        }
      }, ctx.signal);
    let outcome: Attempt;
    try {
      outcome = await once().catch(async (error: unknown) => {
        // A retry can meet the pause another request's 429 caused: waited out once, so the answer is not lost (P9-03).
        const pause = lastError === undefined || waited ? undefined : backoffPause(error);
        if (pause === undefined || pause > MAX_RETRY_AFTER_MS) throw error;
        waited = true;
        await waitUnlessStopped(sleep, pause, ctx.signal);
        return once();
      });
    } catch (error) {
      throw failed(error);
    }
    if (outcome.kind === 'ok') {
      return {
        data: outcome.data as T,
        attempts: attempt,
        status: outcome.status,
        ...(op.response === 'text' ? { contentType: outcome.contentType } : {}),
      };
    }
    lastError = outcome.error;
    // Tell every caller of this credential, not only this one (P2-07).
    if (outcome.error.code === ErrorCode.UpstreamRateLimited)
      await gate?.backoff(conn.credentialId, op.code, outcome.retryAfterMs);
    const exp = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** (attempt - 1));
    const delay = Math.max(jitter() * exp, outcome.retryAfterMs ?? 0);
    if (attempt === maxAttempts || delay > MAX_RETRY_AFTER_MS) break;
    log.info('upstream retry', { attempt, code: outcome.error.code, delayMs: Math.round(delay) });
    await waitUnlessStopped(sleep, delay, ctx.signal);
  }
  throw failed(lastError ?? new MbError(ErrorCode.UpstreamUnavailable, 'Mirakl is unavailable.'));
}

/** How long the shared gate's pause after a 429 still lasts, when `error` is its refusal for that reason. */
function backoffPause(error: unknown): number | undefined {
  if (!isMbError(error) || error.code !== ErrorCode.RateLimited || error.details?.['limit'] !== 'backoff')
    return undefined;
  const ms = error.details['retryAfterMs'];
  return typeof ms === 'number' ? ms : undefined;
}

function statusError(
  ctx: ToolContext,
  conn: Connection,
  op: Operation,
  status: number,
  messages: UpstreamMessage[],
): MbError {
  const withMessages =
    messages.length > 0 ? { details: { status, messages } } : { details: { status }, localDetails: true };
  switch (status) {
    case 400:
      return new MbError(ErrorCode.UpstreamRejected, `Mirakl rejected the ${op.code} request (HTTP 400).`, {
        hint: isWriteOperation(op)
          ? 'Mirakl refused the change, so nothing was changed: the order or offer is probably not in a state that allows it, or a value is not valid. See the message in details and read the current state.'
          : 'A filter value is probably not valid for this instance (an unknown state code, a date range that is too long, too many ids). See the message in details.',
        ...withMessages,
      });
    case 401:
      if (conn.auth.kind === 'oauth2') forgetToken(ctx, conn);
      return new MbError(
        ErrorCode.UpstreamAuth,
        `Mirakl refused the credentials of connection "${conn.name}" (HTTP 401).`,
        {
          hint:
            conn.auth.kind === 'api-key'
              ? 'Check the key and MB_AUTH: shop API keys are sent as they are (api-key), operator API tokens as bearer. Run whoami.'
              : 'Check the token or client credentials and that they belong to this instance (test and production instances have different credentials). Run whoami.',
          details: { connection: conn.name, status },
          localDetails: true,
        },
      );
    case 403:
      return new MbError(
        ErrorCode.UpstreamForbidden,
        `Mirakl refused ${op.code} for connection "${conn.name}" (HTTP 403).`,
        {
          hint: `The credential works but may not call this API: check the user's roles and permissions in the Mirakl back office, and that MB_ROLE (${conn.role}) matches the kind of credential.`,
          ...withMessages,
        },
      );
    case 404:
      return new MbError(ErrorCode.NotFound, `Mirakl found nothing for ${op.code} (HTTP 404).`, {
        hint: 'Check the identifier. If every call answers 404, check the instance URL (it should end in /api) with whoami.',
        ...withMessages,
      });
    default:
      return new MbError(ErrorCode.UpstreamError, `Mirakl answered HTTP ${status} to ${op.code}.`, {
        hint: 'Run whoami to check the connection; try again later if it persists.',
        ...withMessages,
      });
  }
}

async function attemptOnce(
  ctx: ToolContext,
  conn: Connection,
  op: Operation,
  url: string,
  attempt: number,
  log: Logger,
  auth: string,
  encoded?: { body: string | FormData; contentType?: string },
): Promise<Attempt> {
  const timeoutMs = ctx.limits.requestTimeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const signal =
    ctx.signal === undefined ? controller.signal : AbortSignal.any([controller.signal, ctx.signal]);
  const started = ctx.clock.now();
  const fetch = recordedFetch(noRedirects(ctx.services.fetch), ctx, op.code);
  let res: Response;
  try {
    res = await fetch(url, {
      method: op.method,
      headers: {
        Accept:
          op.response === 'text' ? 'text/csv, text/plain, application/xml, */*;q=0.1' : 'application/json',
        Authorization: auth,
        'User-Agent': USER_AGENT,
        'X-Request-Id': uuidV4(ctx.random),
        ...(encoded?.contentType === undefined ? {} : { 'Content-Type': encoded.contentType }),
      },
      ...(encoded === undefined ? {} : { body: encoded.body }),
      signal,
    });
  } catch (cause) {
    clearTimeout(timer);
    if (ctx.signal?.aborted) throw timeLimitError();
    if (controller.signal.aborted) {
      throw new MbError(
        ErrorCode.UpstreamTimeout,
        `Mirakl did not answer ${op.code} within ${timeoutMs} ms.`,
        {
          hint: 'Try again, or narrow the request (fewer rows, a shorter date range).',
          details: { timeoutMs },
          localDetails: true,
        },
      );
    }
    log.info('upstream network error', { attempt, error: cause });
    return {
      kind: 'retry',
      error: new MbError(ErrorCode.UpstreamUnavailable, 'Could not reach the Mirakl instance.', {
        hint: 'Network problem, or a wrong instance URL (run whoami). Try again shortly.',
      }),
      retryAfterMs: undefined,
    };
  }
  try {
    const { status } = res;
    log.debug('upstream response', { attempt, status, ms: ctx.clock.now() - started });
    if (status >= 200 && status < 300) {
      const contentType = (res.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
      const bytes = await readCapped(res, ctx.limits.maxResponseBytes);
      if (op.response === 'text')
        return { kind: 'ok', data: new TextDecoder().decode(bytes), contentType, status };
      if (bytes.byteLength === 0) return { kind: 'ok', data: null, contentType, status };
      try {
        return { kind: 'ok', data: JSON.parse(new TextDecoder().decode(bytes)), contentType, status };
      } catch {
        throw new MbError(ErrorCode.UpstreamError, `Mirakl returned an unreadable answer to ${op.code}.`, {
          hint: 'Check the instance URL with whoami: it must point at the API (…/api), not at the back office.',
        });
      }
    }
    if (status >= 300 && status < 400) {
      discard(res);
      throw new MbError(
        ErrorCode.UpstreamError,
        `Mirakl answered ${op.code} with a redirect (HTTP ${status}); it was not followed.`,
        {
          hint: 'Check the instance URL (MB_URL): use the API address, usually https://<instance>.mirakl.net/api.',
        },
      );
    }
    if (status === 429 || status === 502 || status === 503 || status === 504) {
      const after = retryAfterMs(res.headers.get('retry-after'), ctx.clock.now());
      discard(res);
      return {
        kind: 'retry',
        error:
          status === 429
            ? new MbError(ErrorCode.UpstreamRateLimited, `Mirakl is rate limiting ${op.code} (HTTP 429).`, {
                hint: 'Mirakl limits how often each API may be called. Wait and try again, or make fewer calls in parallel.',
              })
            : new MbError(ErrorCode.UpstreamUnavailable, `Mirakl is unavailable (HTTP ${status}).`, {
                hint: 'Try again shortly.',
              }),
        retryAfterMs: after,
      };
    }
    throw statusError(ctx, conn, op, status, sanitizeErrorBody(await readJsonPrefix(res)));
  } finally {
    clearTimeout(timer);
  }
}
