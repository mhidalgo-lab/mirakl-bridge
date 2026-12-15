// SPDX-License-Identifier: Apache-2.0
// /tokens and /audit. A token's text is returned once, in the create response; only its hash is stored.
import {
  DEFAULT_DEVICE_TOKEN_TTL_MS,
  hashToken,
  MAX_LIVE_DEVICE_TOKENS_PER_USER,
  newToken,
} from '@mirakl-bridge/auth';
import type { TokenRecord } from '@mirakl-bridge/storage';
import { listBody, pageRequest, type Router } from './api.ts';
import { conflict, invalid, isStorageError, notFound } from './errors.ts';
import { AuditPurge, AuditQuery, TokenCreate, TokenQuery } from './schemas.ts';
import { tokenView } from './views.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_ADMIN_TOKEN_TTL_MS = 30 * DAY_MS;
const PURGE_BATCH = 1000;
const PURGE_MAX_BATCHES = 100;

export function tokenRoutes(r: Router): void {
  const { storage, config, random } = r.deps;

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
    const user = await storage.users.get(body.userId);
    if (user === undefined) throw invalid('userId', 'no user has that id');
    if (user.disabledAt !== undefined) throw invalid('userId', 'the user is disabled');

    if (body.kind === 'admin') {
      if (body.workspaceId !== undefined)
        throw invalid('workspaceId', 'an admin token is not for a workspace');
      if (user.role !== 'owner' && user.role !== 'admin')
        throw invalid('userId', 'only an owner or an admin can hold an admin token');
      if (user.id !== q.actor.user.id) q.requireOwner('create an admin token for another user');
    } else {
      if (body.workspaceId === undefined) throw invalid('workspaceId', 'is required for a device token');
      if ((await storage.workspaces.get(body.workspaceId)) === undefined)
        throw invalid('workspaceId', 'no workspace has that id');
      const grants = await storage.grants.list({ workspaceId: body.workspaceId, userId: user.id, limit: 1 });
      if (grants.items.length === 0)
        throw invalid('userId', 'the user has no grant on that workspace', 'Create a grant first.');
    }

    const ttl =
      body.expiresInDays !== undefined
        ? body.expiresInDays * DAY_MS
        : body.kind === 'admin'
          ? DEFAULT_ADMIN_TOKEN_TTL_MS
          : DEFAULT_DEVICE_TOKEN_TTL_MS;
    const text = newToken(body.kind, random);
    // One cap per kind (10 each, device and admin tokens counted apart), enforced in the insert itself.
    let record: TokenRecord;
    try {
      record = await storage.tokens.create(
        {
          kind: body.kind,
          userId: user.id,
          ...(body.workspaceId === undefined ? {} : { workspaceId: body.workspaceId }),
          name: body.name,
          hash: await hashToken(text),
          expiresAt: q.now + ttl,
        },
        q.now,
        {
          audit: q.audit(body.workspaceId === undefined ? {} : { workspaceId: body.workspaceId }),
          maxLive: MAX_LIVE_DEVICE_TOKENS_PER_USER,
        },
      );
    } catch (e) {
      if (isStorageError(e) && e.code === 'conflict' && /most live tokens/.test(e.message))
        throw conflict(
          `This user already has ${MAX_LIVE_DEVICE_TOKENS_PER_USER} live ${body.kind} tokens.`,
          'Revoke one that is no longer used (POST /tokens/:id/revoke) and try again.',
        );
      throw e;
    }
    return { status: 201, body: { ...tokenView(record), token: text } };
  });

  r.route('POST', '/tokens/:id/revoke', { action: 'token.revoke' }, async (q) => {
    const id = q.id('token');
    const t = await storage.tokens.get(id);
    if (t === undefined) throw notFound('token');
    if (t.kind === 'admin' && t.userId !== q.actor.user.id)
      q.requireOwner("revoke another user's admin token");
    await storage.tokens.revoke(id, q.now, {
      audit: q.audit({
        targetId: id,
        ...(t.workspaceId === undefined ? {} : { workspaceId: t.workspaceId }),
      }),
    });
    const after = await storage.tokens.get(id);
    return { body: tokenView(after ?? t) };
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
