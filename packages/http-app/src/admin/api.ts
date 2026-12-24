// SPDX-License-Identifier: Apache-2.0
// The frame every admin route runs in: authenticate, rate-limit, parse, answer, and write the `refused` audit row of a
// refused mutation. Routes are written against `Req` and return a `Reply`; nothing here knows a resource.
import { bearerToken, hashToken, isLive, timingSafeEqualHex, tokenKind } from '@mirakl-bridge/auth';
import { ErrorCode, newRequestId, type SharedServices } from '@mirakl-bridge/core';
import type { PageRequest, TokenRecord, UserRecord } from '@mirakl-bridge/storage';
import type { Context, Hono } from 'hono';
import type { z } from 'zod';
import type { AppDeps } from '../deps.ts';
import { failureBucket } from '../security.ts';
import { createSecurityLog } from '../security-log.ts';
import {
  AdminCode,
  ApiError,
  fromStorage,
  fromZod,
  isStorageError,
  notFound,
  unauthenticated,
} from './errors.ts';
import { makeOpContext, type OpContext } from './ops.ts';
import { IdParam } from './schemas.ts';

export interface Actor {
  readonly user: UserRecord;
  readonly token: TokenRecord;
}

export interface Reply {
  readonly status?: number;
  /** Absent: an empty body (204). */
  readonly body?: unknown;
}

export interface Req extends OpContext {
  readonly actor: Actor;
  /** The path id, checked for shape; a malformed id is a 404 like an unknown one. */
  id(resource: string, param?: string): string;
  body<S extends z.ZodType>(schema: S, options?: { optional?: boolean }): Promise<z.output<S>>;
  query<S extends z.ZodType>(schema: S): z.output<S>;
}

export interface RouteSpec {
  /** `<resource>.<verb>`: present on every mutation; it is the audit action. */
  readonly action?: string;
  /** Owner-only whatever the body says. */
  readonly ownerOnly?: boolean;
}

export type Handler = (req: Req) => Promise<Reply>;

export interface Router {
  readonly deps: AppDeps;
  readonly services: SharedServices;
  route(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, spec: RouteSpec, h: Handler): void;
}

const JSON_TYPE = /^application\/json\s*(?:;\s*charset=utf-8)?$/i;
const TOUCH_EVERY_MS = 60_000;

function readLimit(c: Context, max: number): number {
  const length = c.req.header('content-length');
  if (length !== undefined && /^\d+$/.test(length) && Number(length) > max)
    throw new ApiError(413, AdminCode.TooLarge, 'The request body is too large.', {
      hint: `Send at most ${max} bytes.`,
    });
  return max;
}

/** Reads the body with a cap enforced while streaming (a lying or missing Content-Length cannot exceed it). */
async function readText(c: Context, max: number): Promise<string> {
  readLimit(c, max);
  const stream = c.req.raw.body;
  if (stream === null) return '';
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new ApiError(413, AdminCode.TooLarge, 'The request body is too large.', {
        hint: `Send at most ${max} bytes.`,
      });
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(all);
  } catch {
    throw new ApiError(400, ErrorCode.InputInvalid, 'The request body is not valid UTF-8.', {
      hint: 'Send JSON encoded as UTF-8.',
    });
  }
}

/** `known`: told about a refused caller who presented a real token, so that the refusal can name the person. */
async function authenticate(
  c: Context,
  deps: AppDeps,
  now: number,
  known: (token: TokenRecord) => Promise<void>,
): Promise<Actor> {
  const text = bearerToken(c.req.header('authorization') ?? null);
  if (text === undefined || tokenKind(text) !== 'admin') throw unauthenticated();
  const hash = await hashToken(text);
  const token = await deps.storage.tokens.byHash(hash);
  if (token === undefined || !timingSafeEqualHex(token.hash, hash)) throw unauthenticated();
  const user =
    token.kind === 'admin' && isLive(token, now) ? await deps.storage.users.get(token.userId) : undefined;
  if (
    user === undefined ||
    user.disabledAt !== undefined ||
    (user.role !== 'owner' && user.role !== 'admin')
  ) {
    await known(token);
    // The same answer as for an unknown token.
    throw unauthenticated();
  }
  if (token.lastUsedAt === undefined || now - token.lastUsedAt >= TOUCH_EVERY_MS)
    await deps.storage.tokens.touch(token.id, now);
  return { user, token };
}

async function limit(deps: AppDeps, actor: Actor, now: number): Promise<void> {
  const hit = await deps.storage.limits.hit(
    `a:${actor.token.id}`,
    deps.config.rateLimits.perAdminPerMinute,
    60_000,
    now,
  );
  if (hit.allowed) return;
  const wait = Math.max(1, Math.ceil((hit.resetAt - now) / 1000));
  throw new ApiError(
    429,
    ErrorCode.RateLimited,
    `This admin token is over its limit of ${deps.config.rateLimits.perAdminPerMinute} requests per minute.`,
    { hint: `Retry in ${wait} seconds.`, retryAfterSeconds: wait },
  );
}

const AUTH_WINDOW_MS = 60_000;

/** A client address that failed to authenticate too often is refused before any token lookup. */
export async function refuseBlockedAddress(
  deps: AppDeps,
  address: string | undefined,
  now: number,
): Promise<void> {
  const bucket = failureBucket(address);
  if (bucket === undefined) return;
  const until = await deps.storage.limits.backoffUntil(`aaf:${bucket}`, now);
  if (until === undefined || until <= now) return;
  const wait = Math.max(1, Math.ceil((until - now) / 1000));
  throw new ApiError(429, ErrorCode.RateLimited, 'Too many failed attempts from this address.', {
    hint: `Wait ${wait} seconds before trying again.`,
    retryAfterSeconds: wait,
  });
}

/**
 * Counts one failed authentication for the client address (only when the host knows it: a shared bucket would let one
 * client lock everyone out) and leaves a throttled `auth` audit row, at most one per address per minute. Neither the
 * token nor its hash is recorded. Never changes the answer: a failure here is logged and swallowed.
 */
export async function recordAuthFailure(
  deps: AppDeps,
  address: string | undefined,
  now: number,
  requestId: string,
  action = 'admin.token.refused',
): Promise<void> {
  try {
    const { storage, config } = deps;
    const bucket = failureBucket(address);
    if (bucket !== undefined) {
      const hit = await storage.limits.hit(
        `aaf:${bucket}`,
        config.rateLimits.authFailuresPerMinute,
        AUTH_WINDOW_MS,
        now,
      );
      if (!hit.allowed) await storage.limits.setBackoff(`aaf:${bucket}`, hit.resetAt);
    }
    const once = await storage.limits.hit(`aafa:${bucket ?? 'unknown'}`, 1, AUTH_WINDOW_MS, now);
    if (once.allowed)
      await storage.audit.append({
        at: now,
        kind: 'auth',
        action,
        outcome: 'refused',
        errorCode: AdminCode.Unauthenticated,
        requestId,
      });
  } catch (error) {
    deps.logger.error('could not record an admin authentication failure', { requestId, error });
  }
}

export function toApiError(e: unknown, deps: AppDeps, requestId: string): ApiError {
  if (e instanceof ApiError) return e;
  if (isStorageError(e)) return fromStorage(e);
  // Anything else is ours to fix: log the kind only (messages may come from a driver), answer with a reference.
  deps.logger.error('admin request failed', {
    requestId,
    error: e instanceof Error ? e.name : 'unknown',
  });
  return new ApiError(500, ErrorCode.Internal, `Internal error. Reference: ${requestId}.`);
}

function respond(c: Context, err: ApiError, requestId: string): Response {
  if (err.retryAfterSeconds !== undefined) c.header('retry-after', String(err.retryAfterSeconds));
  if (err.status === 401) c.header('www-authenticate', 'Bearer');
  const error: Record<string, string> = { code: err.code, message: err.message };
  if (err.hint !== undefined) error['hint'] = err.hint;
  c.header('x-request-id', requestId);
  return c.json({ error }, err.status as 400);
}

/** Registers routes on `app` with the shared frame. */
export function createRouter(app: Hono, deps: AppDeps, services: SharedServices): Router {
  const maxBytes = deps.config.maxRequestBytes;
  const security = createSecurityLog(deps);
  return {
    deps,
    services,
    route(method, path, spec, handler) {
      app.on(method, path, async (c): Promise<Response> => {
        const requestId = newRequestId(deps.random);
        const now = deps.clock.now();
        let actor: Actor | undefined;
        c.header('cache-control', 'no-store');
        c.header('x-request-id', requestId);
        try {
          const address = deps.clientAddress?.(c.req.raw, c.env);
          await refuseBlockedAddress(deps, address, now);
          try {
            actor = await authenticate(c, deps, now, (token) =>
              security.refused(
                {
                  action: 'admin.access.refused',
                  kind: 'auth',
                  userId: token.userId,
                  tokenId: token.id,
                  errorCode: AdminCode.Unauthenticated,
                  requestId,
                },
                'admin request refused: this token or its owner may not use the admin API',
                { route: path },
              ),
            );
          } catch (e) {
            if (e instanceof ApiError && e.status === 401)
              await recordAuthFailure(deps, address, now, requestId);
            throw e;
          }
          await limit(deps, actor, now);
          const user = actor.user;
          const who = actor;
          const base = makeOpContext({
            deps,
            services,
            user,
            token: who.token,
            now,
            requestId,
            action: spec.action ?? 'admin.unknown',
          });
          const req: Req = {
            ...base,
            actor: who,
            id(resource, param = 'id') {
              const parsed = IdParam.safeParse(c.req.param(param));
              if (!parsed.success) throw notFound(resource);
              return parsed.data;
            },
            async body(schema, options) {
              const type = c.req.header('content-type');
              const absent = c.req.raw.body === null;
              if (!(options?.optional === true && absent) && (type === undefined || !JSON_TYPE.test(type)))
                throw new ApiError(
                  415,
                  AdminCode.UnsupportedMedia,
                  'The request body must be JSON with Content-Type: application/json.',
                  { hint: 'Send "Content-Type: application/json" and a JSON object.' },
                );
              const text = await readText(c, maxBytes);
              if (text.length === 0 && options?.optional === true) return schema.parse({});
              let json: unknown;
              try {
                json = JSON.parse(text);
              } catch {
                throw new ApiError(400, ErrorCode.InputInvalid, 'The request body is not valid JSON.', {
                  hint: 'Send one JSON object.',
                });
              }
              const parsed = schema.safeParse(json);
              if (!parsed.success) throw fromZod(parsed.error);
              return parsed.data;
            },
            query(schema) {
              const seen = new Map<string, string>();
              for (const [k, v] of new URL(c.req.url).searchParams) {
                if (seen.has(k))
                  throw new ApiError(400, ErrorCode.InputInvalid, 'A query parameter is repeated.', {
                    hint: 'Send each query parameter once.',
                  });
                seen.set(k, v);
              }
              const parsed = schema.safeParse(Object.fromEntries(seen));
              if (!parsed.success) {
                const e = fromZod(parsed.error);
                throw new ApiError(400, e.code, e.message.replace(/^body /, 'query '), {
                  ...(e.hint === undefined ? {} : { hint: e.hint }),
                });
              }
              return parsed.data;
            },
          };
          if (spec.ownerOnly === true) req.requireOwner('do this');
          const reply = await handler(req);
          deps.logger.info('admin request', {
            requestId,
            userId: who.user.id,
            // Not `tokenId`: the logger redacts any field named like a token, and this is the row id, not the secret.
            authId: who.token.id,
            action: spec.action ?? `${method} ${path}`,
            status: reply.status ?? 200,
          });
          if (reply.body === undefined) return c.body(null, (reply.status ?? 204) as 204);
          return c.json(reply.body, (reply.status ?? 200) as 200);
        } catch (e) {
          const err = toApiError(e, deps, requestId);
          if (
            actor !== undefined &&
            spec.action !== undefined &&
            err.status >= 400 &&
            err.status < 500 &&
            err.status !== 429
          ) {
            // Best effort: the refusal itself is not worth failing the answer for.
            const target = IdParam.safeParse(c.req.param('id'));
            try {
              await deps.storage.audit.append({
                at: now,
                kind: 'admin',
                action: spec.action,
                outcome: 'refused',
                userId: actor.user.id,
                tokenId: actor.token.id,
                requestId,
                errorCode: err.code,
                ...(target.success ? { targetId: target.data } : {}),
              });
            } catch {
              deps.logger.warn('admin refusal could not be audited', { requestId });
            }
          }
          // A refused read: a mutation left its row above, a read leaves a throttled one (P9-13).
          if (actor !== undefined && spec.action === undefined && err.status === 403)
            await security.refused(
              {
                // The first segment of our own route, `/instances/:id` -> `instances.read`.
                action: `${path.split('/')[1]}.read`,
                kind: 'admin',
                userId: actor.user.id,
                tokenId: actor.token.id,
                errorCode: err.code,
                requestId,
              },
              'admin read refused: the role does not allow it',
              { route: path },
            );
          deps.logger.info('admin request refused', {
            requestId,
            ...(actor === undefined ? {} : { userId: actor.user.id, authId: actor.token.id }),
            action: spec.action ?? `${method} ${path}`,
            status: err.status,
            code: err.code,
          });
          return respond(c, err, requestId);
        }
      });
    },
  };
}

export function pageRequest(q: { limit?: number | undefined; after?: string | undefined }): PageRequest {
  return {
    ...(q.limit === undefined ? {} : { limit: q.limit }),
    ...(q.after === undefined ? {} : { after: q.after }),
  };
}

export function listBody<T, V = T>(
  page: { items: readonly T[]; next?: string | undefined },
  view: (item: T) => V = (x) => x as unknown as V,
): { items: V[]; next?: string } {
  return { items: page.items.map(view), ...(page.next === undefined ? {} : { next: page.next }) };
}

/** The object without its undefined members (storage patches refuse an explicit undefined). */
export function defined<T extends object>(o: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}
