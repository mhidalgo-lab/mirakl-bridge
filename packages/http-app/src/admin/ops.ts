// SPDX-License-Identifier: Apache-2.0
// What a shared operation runs with. The admin API and the panel both call the operations of `users.ts` and
// `tokens.ts` with one of these: one role check, one validation and one audit row (written in the same batch as the
// change) for both. The panel has a session instead of a token, so `tokenId` is absent there.
import type { NewAuditRecord, UserRecord } from '@mirakl-bridge/storage';
import type { AppDeps } from '../deps.ts';
import type { ApiError } from './errors.ts';

export interface OpContext {
  readonly deps: AppDeps;
  /** The person acting, read fresh from storage by the caller. */
  readonly actor: UserRecord;
  readonly tokenId?: string;
  readonly now: number;
  readonly requestId: string;
}

export const isOwnerContext = (ctx: OpContext): boolean => ctx.actor.role === 'owner';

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
    userId: ctx.actor.id,
    ...(ctx.tokenId === undefined ? {} : { tokenId: ctx.tokenId }),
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
      userId: ctx.actor.id,
      ...(ctx.tokenId === undefined ? {} : { tokenId: ctx.tokenId }),
      requestId: ctx.requestId,
      errorCode: err.code,
      ...(targetId === undefined ? {} : { targetId }),
    });
  } catch {
    ctx.deps.logger.warn('admin refusal could not be audited', { requestId: ctx.requestId });
  }
}
