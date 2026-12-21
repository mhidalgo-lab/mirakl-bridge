// SPDX-License-Identifier: Apache-2.0
// What a shared operation runs with. The admin API and the panel both call the operations of `users.ts` and
// `tokens.ts` with one of these: one role check, one validation and one audit row (written in the same batch as the
// change) for both. The panel has a session instead of a token, so `tokenId` is absent there.
import type { SharedServices } from '@mirakl-bridge/core';
import type { NewAuditRecord, TokenRecord, UserRecord } from '@mirakl-bridge/storage';
import type { AppDeps } from '../deps.ts';
import { type ApiError, forbidden } from './errors.ts';

/**
 * What every shared operation (instances, credentials, workspaces, grants, users, tokens, personal keys) runs with:
 * the one definition, built by `makeOpContext` for an admin API request (a token) and for a panel request (a session,
 * so `actor.token` is absent). `audit` is the audit row of the operation's own action; `opAudit` writes one for an
 * explicit action.
 */
export interface OpContext {
  readonly deps: AppDeps;
  readonly services: SharedServices;
  /** The person acting, read fresh from storage by the caller (only the id and role are used). */
  readonly actor: {
    readonly user: Pick<UserRecord, 'id' | 'role'>;
    readonly token?: Pick<TokenRecord, 'id'>;
  };
  readonly now: number;
  readonly requestId: string;
  readonly isOwner: boolean;
  /** The audit row of this mutation (outcome ok), to pass to the storage call. */
  audit(extra?: { targetId?: string; workspaceId?: string; action?: string }): NewAuditRecord;
  requireOwner(what: string): void;
}

export interface OpContextInput {
  readonly deps: AppDeps;
  readonly services: SharedServices;
  readonly user: Pick<UserRecord, 'id' | 'role'>;
  readonly token?: Pick<TokenRecord, 'id'>;
  readonly now: number;
  readonly requestId: string;
  /** The audit action of `audit()`. */
  readonly action?: string;
}

export function makeOpContext(input: OpContextInput): OpContext {
  const { user, token, now, requestId } = input;
  const isOwner = user.role === 'owner';
  return {
    deps: input.deps,
    services: input.services,
    actor: token === undefined ? { user } : { user, token },
    now,
    requestId,
    isOwner,
    audit(extra = {}) {
      return {
        at: now,
        kind: 'admin',
        action: extra.action ?? input.action ?? 'admin.unknown',
        outcome: 'ok',
        userId: user.id,
        ...(token === undefined ? {} : { tokenId: token.id }),
        requestId,
        ...(extra.targetId === undefined ? {} : { targetId: extra.targetId }),
        ...(extra.workspaceId === undefined ? {} : { workspaceId: extra.workspaceId }),
      };
    },
    requireOwner(what) {
      if (!isOwner)
        throw forbidden(`Only an owner can ${what}.`, 'Ask an owner to do this, or to make you one.');
    },
  };
}

export const isOwnerContext = (ctx: OpContext): boolean => ctx.isOwner;

/** The audit row of a mutation (outcome ok). */
export function opAudit(
  ctx: OpContext,
  action: string,
  extra: { targetId?: string; workspaceId?: string } = {},
): NewAuditRecord {
  return {
    at: ctx.now,
    kind: 'admin',
    action,
    outcome: 'ok',
    userId: ctx.actor.user.id,
    ...(ctx.actor.token === undefined ? {} : { tokenId: ctx.actor.token.id }),
    requestId: ctx.requestId,
    ...(extra.targetId === undefined ? {} : { targetId: extra.targetId }),
    ...(extra.workspaceId === undefined ? {} : { workspaceId: extra.workspaceId }),
  };
}

/** The `refused` row of a mutation the rules turned down. Best effort: the refusal is not worth failing the answer. */
export async function recordRefusal(
  ctx: OpContext,
  action: string,
  err: ApiError,
  targetId?: string,
): Promise<void> {
  try {
    await ctx.deps.storage.audit.append({
      at: ctx.now,
      kind: 'admin',
      action,
      outcome: 'refused',
      userId: ctx.actor.user.id,
      ...(ctx.actor.token === undefined ? {} : { tokenId: ctx.actor.token.id }),
      requestId: ctx.requestId,
      errorCode: err.code,
      ...(targetId === undefined ? {} : { targetId }),
    });
  } catch {
    ctx.deps.logger.warn('admin refusal could not be audited', { requestId: ctx.requestId });
  }
}
