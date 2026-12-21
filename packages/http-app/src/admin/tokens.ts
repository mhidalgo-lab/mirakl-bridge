// SPDX-License-Identifier: Apache-2.0
// /tokens and /audit. A token's text is returned once, in the create response; only its hash is stored.
import {
  DEFAULT_DEVICE_TOKEN_TTL_MS,
  hashToken,
  MAX_LIVE_DEVICE_TOKENS_PER_USER,
  newToken,
} from '@mirakl-bridge/auth';
import { ErrorCode } from '@mirakl-bridge/core';
import type { TokenRecord } from '@mirakl-bridge/storage';
import type { AppDeps } from '../deps.ts';
import { listBody, pageRequest, type Router } from './api.ts';
import { ApiError, conflict, forbidden, invalid, isStorageError, notFound } from './errors.ts';
import { isOwnerContext, type OpContext, opAudit } from './ops.ts';
import { AuditPurge, AuditQuery, TokenCreate, TokenQuery } from './schemas.ts';
import { tokenView } from './views.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_ADMIN_TOKEN_TTL_MS = 30 * DAY_MS;
/** Device tokens a person can be given per hour, however many are revoked in between (ADR-0022 review A4). */
export const DEVICE_TOKENS_PER_HOUR = 20;
const HOUR_MS = 60 * 60 * 1000;
// Control and format (bidi, zero-width) characters have no place in a label that is shown in lists and audit views.
const UNSAFE_NAME = /[\p{Cc}\p{Cf}]/u;
const PURGE_BATCH = 1000;
const PURGE_MAX_BATCHES = 100;

/** The shared per-person limit on making device tokens (every path: API, CLI, admin panel, account screen). */
export async function takeDeviceTokenSlot(
  storage: AppDeps['storage'],
  userId: string,
  now: number,
): Promise<void> {
  const hit = await storage.limits.hit(`tokmk:${userId}`, DEVICE_TOKENS_PER_HOUR, HOUR_MS, now);
  if (hit.allowed) return;
  const wait = Math.max(1, Math.ceil((hit.resetAt - now) / 1000));
  throw new ApiError(
    429,
    ErrorCode.RateLimited,
    `At most ${DEVICE_TOKENS_PER_HOUR} device tokens can be created for one person per hour.`,
    { hint: `Retry in ${wait} seconds.`, retryAfterSeconds: wait },
  );
}

/** Whether a token name is acceptable: no control or format (bidi, zero-width) characters. */
export const isSafeTokenName = (name: string): boolean => !UNSAFE_NAME.test(name);

/**
 * Makes a token and returns it with its text (shown once; only the hash is stored). An admin token for another person is
 * owner-only. A device token needs a grant of the person on the workspace; for someone else it is owner-only too, and on
 * a `personal` workspace nobody makes one for anyone but themselves (ADR-0022, amended during P4-09): that token runs
 * on the holder's own Mirakl key. Admins make device tokens for themselves only.
 */
export async function createToken(
  ctx: OpContext,
  body: {
    kind: 'device' | 'admin';
    userId: string;
    workspaceId?: string | undefined;
    name: string;
    /** A device token that may write (ADR-0024); needs the grant's `writes`. Default off. */
    writes?: boolean | undefined;
    expiresInDays?: number | undefined;
  },
): Promise<{ record: TokenRecord; text: string }> {
  const { storage, random } = ctx.deps;
  if (!isSafeTokenName(body.name)) throw invalid('name', 'must not contain control or format characters');
  const user = await storage.users.get(body.userId);
  if (user === undefined) throw invalid('userId', 'no user has that id');
  if (user.disabledAt !== undefined) throw invalid('userId', 'the user is disabled');

  if (body.kind === 'admin') {
    if (body.workspaceId !== undefined) throw invalid('workspaceId', 'an admin token is not for a workspace');
    if (user.role !== 'owner' && user.role !== 'admin')
      throw invalid('userId', 'only an owner or an admin can hold an admin token');
    if (user.id !== ctx.actor.user.id && !isOwnerContext(ctx))
      throw forbidden(
        'Only an owner can create an admin token for another user.',
        'Ask an owner to do this, or to make you one.',
      );
  } else {
    if (body.workspaceId === undefined) throw invalid('workspaceId', 'is required for a device token');
    const forOther = user.id !== ctx.actor.user.id;
    if (forOther && !isOwnerContext(ctx))
      throw forbidden(
        'Only an owner can create a device token for another person.',
        'Create your own token, or ask an owner to do this.',
      );
    const workspace = await storage.workspaces.get(body.workspaceId);
    if (workspace === undefined) throw invalid('workspaceId', 'no workspace has that id');
    if (forOther && workspace.mode === 'personal')
      throw forbidden(
        'A device token for a personal workspace is made only by the person whose key it uses.',
        'The person creates it in their account.',
      );
    const grants = await storage.grants.list({ workspaceId: body.workspaceId, userId: user.id, limit: 1 });
    const grant = grants.items[0];
    if (grant === undefined)
      throw invalid('userId', 'the user has no grant on that workspace', 'Create a grant first.');
    if (body.writes === true && !grant.writes)
      throw invalid(
        'writes',
        "the user's grant does not allow writes",
        'An owner turns writes on for the grant first.',
      );
  }
  if (body.writes === true && body.kind !== 'device')
    throw invalid('writes', 'only a device token may write');

  if (body.kind === 'device') await takeDeviceTokenSlot(storage, user.id, ctx.now);

  const ttl =
    body.expiresInDays !== undefined
      ? body.expiresInDays * DAY_MS
      : body.kind === 'admin'
        ? DEFAULT_ADMIN_TOKEN_TTL_MS
        : DEFAULT_DEVICE_TOKEN_TTL_MS;
  const text = newToken(body.kind, random);
  // One cap per kind (10 each, device and admin tokens counted apart), enforced in the insert itself.
  try {
    const record = await storage.tokens.create(
      {
        kind: body.kind,
        userId: user.id,
        ...(body.workspaceId === undefined ? {} : { workspaceId: body.workspaceId }),
        name: body.name,
        hash: await hashToken(text),
        expiresAt: ctx.now + ttl,
        ...(body.writes === true ? { writes: true } : {}),
      },
      ctx.now,
      {
        audit: opAudit(
          ctx,
          body.writes === true ? 'token.create_writes' : 'token.create',
          body.workspaceId === undefined ? {} : { workspaceId: body.workspaceId },
        ),
        maxLive: MAX_LIVE_DEVICE_TOKENS_PER_USER,
      },
    );
    return { record, text };
  } catch (e) {
    if (isStorageError(e) && e.code === 'conflict' && /most live tokens/.test(e.message))
      throw conflict(
        `This user already has ${MAX_LIVE_DEVICE_TOKENS_PER_USER} live ${body.kind} tokens.`,
        'Revoke one that is no longer used (POST /tokens/:id/revoke) and try again.',
      );
    throw e;
  }
}

/** Revokes a token. An admin token of another person is owner-only. */
export async function revokeToken(ctx: OpContext, id: string): Promise<TokenRecord> {
  const { storage } = ctx.deps;
  const t = await storage.tokens.get(id);
  if (t === undefined) throw notFound('token');
  if (t.kind === 'admin' && t.userId !== ctx.actor.user.id && !isOwnerContext(ctx))
    throw forbidden(
      "Only an owner can revoke another user's admin token.",
      'Ask an owner to do this, or to make you one.',
    );
  await storage.tokens.revoke(id, ctx.now, {
    audit: opAudit(ctx, 'token.revoke', {
      targetId: id,
      ...(t.workspaceId === undefined ? {} : { workspaceId: t.workspaceId }),
    }),
  });
  return (await storage.tokens.get(id)) ?? t;
}

export function tokenRoutes(r: Router): void {
  const { storage, config } = r.deps;

  r.route('GET', '/tokens', {}, async (q) => {
    const f = q.query(TokenQuery);
    const page = await storage.tokens.list({
      ...pageRequest(f),
      ...(f.userId === undefined ? {} : { userId: f.userId }),
      ...(f.workspaceId === undefined ? {} : { workspaceId: f.workspaceId }),
      ...(f.kind === undefined ? {} : { kind: f.kind }),
    });
    return { body: listBody(page, tokenView) };
  });

  r.route('GET', '/tokens/:id', {}, async (q) => {
    const t = await storage.tokens.get(q.id('token'));
    if (t === undefined) throw notFound('token');
    return { body: tokenView(t) };
  });

  r.route('POST', '/tokens', { action: 'token.create' }, async (q) => {
    const body = await q.body(TokenCreate);
    const { record, text } = await createToken(q, body);
    return { status: 201, body: { ...tokenView(record), token: text } };
  });

  r.route('POST', '/tokens/:id/revoke', { action: 'token.revoke' }, async (q) => {
    return { body: tokenView(await revokeToken(q, q.id('token'))) };
  });

  // ---- audit -----------------------------------------------------------------------------------------------

  r.route('GET', '/audit', {}, async (q) => {
    const f = q.query(AuditQuery);
    const page = await storage.audit.list({
      ...pageRequest(f),
      ...(f.workspace === undefined ? {} : { workspaceId: f.workspace }),
      ...(f.user === undefined ? {} : { userId: f.user }),
      ...(f.since === undefined ? {} : { since: f.since }),
    });
    return { body: listBody(page) };
  });

  r.route('POST', '/audit/purge', { action: 'audit.purge', ownerOnly: true }, async (q) => {
    const body = await q.body(AuditPurge, { optional: true });
    const before = body.before ?? q.now - config.auditRetentionDays * DAY_MS;
    if (before > q.now) throw invalid('before', 'must not be in the future');
    // The purge itself leaves a row first (dated now, so it is never among the rows it removes).
    await storage.audit.append(q.audit());
    let deleted = 0;
    let complete = false;
    for (let i = 0; i < PURGE_MAX_BATCHES; i++) {
      const n = await storage.audit.purge(before, PURGE_BATCH);
      deleted += n;
      if (n < PURGE_BATCH) {
        complete = true;
        break;
      }
    }
    return { body: { deleted, before, complete } };
  });
}
