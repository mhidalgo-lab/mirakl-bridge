// SPDX-License-Identifier: Apache-2.0
// The team server's side of the write pipeline (ADR-0024): the storage-backed `WriteApprovals` one MCP request hands to
// core, and the pieces the panel's approval page shares with it (limits, audit rows, the approval link). Audit rows of
// kind `write` hold names, ids and counts: the tool, the operation code, the pending id (target), the first 16
// characters of the fingerprint, the route and the number of targets. Never a message text, a price or an upstream value.
import {
  DEFAULT_PRICE_CHANGE_PCT,
  ErrorCode,
  MAX_OPEN_PROPOSALS,
  MbError,
  PENDING_TTL_MS,
  type PendingWrite,
  type Proposal,
  type ToolContext,
  type WriteAllowance,
  type WriteApprovals,
  type WriteOutcome,
} from '@mirakl-bridge/core';
import {
  type NewAuditRecord,
  type PendingWriteRecord,
  type PendingWriteScope,
  type Storage,
  StorageError,
  type WriteLimits,
} from '@mirakl-bridge/storage';
import { type AppConfig, DEFAULT_WRITE_LIMIT_DEPLOYMENT, DEFAULT_WRITE_LIMIT_GRANT } from './deps.ts';

/** Most writes one person may have waiting for a decision at once (the same bound as stdio, ADR-0024). */
export const MAX_PENDING_PER_PERSON: number = MAX_OPEN_PROPOSALS;

/** Who a write belongs to: the person, the token and workspace of the connection, and the grant that allows it. */
export interface WriteCaller {
  readonly userId: string;
  readonly tokenId: string;
  readonly workspaceId: string;
  readonly grantId: string;
  readonly passThrough?: boolean;
}

/** The two daily allowances of this deployment, for one grant. */
export function writeLimits(config: AppConfig, grantId: string): WriteLimits {
  return {
    grantId,
    grant: config.writes?.limitPerGrant ?? DEFAULT_WRITE_LIMIT_GRANT,
    deployment: config.writes?.limitPerDeployment ?? DEFAULT_WRITE_LIMIT_DEPLOYMENT,
  };
}

/** The approval page of a pending write: always on the server's public origin. */
export function approvalLink(config: AppConfig, id: string): string {
  return `${new URL(config.publicUrl).origin}/account/approvals/${id}`;
}

type WriteEvent = 'write.proposed' | 'write.approved' | 'write.declined' | 'write.intent' | 'write.outcome';

/**
 * The audit row of one step. Outcomes: proposed, approved and intent are `ok`; a decline is `refused`; the outcome
 * row is `ok`, `error` (Mirakl refused: nothing changed) or `unknown` (sent, no clear answer).
 */
export function writeAuditRow(
  event: WriteEvent,
  p: Pick<PendingWriteRecord, 'id' | 'tool' | 'operation' | 'fingerprint' | 'targets'>,
  who: Pick<WriteCaller, 'userId' | 'tokenId' | 'workspaceId'>,
  at: number,
  extra: {
    via?: 'client' | 'panel';
    outcome?: WriteOutcome;
    errorCode?: string | null;
    requestId?: string;
  } = {},
): NewAuditRecord {
  const outcome: NewAuditRecord['outcome'] =
    event === 'write.declined' ? 'refused' : event === 'write.outcome' ? (extra.outcome ?? 'ok') : 'ok';
  return {
    at,
    kind: 'write',
    action: event,
    outcome,
    userId: who.userId,
    tokenId: who.tokenId,
    workspaceId: who.workspaceId,
    targetId: p.id,
    argNames: [
      `tool=${p.tool}`,
      `op=${p.operation}`,
      `fp=${p.fingerprint.slice(0, 16)}`,
      `targets=${p.targets.length}`,
      ...(extra.via === undefined ? [] : [`via=${extra.via}`]),
    ],
    ...(extra.errorCode === undefined || extra.errorCode === null ? {} : { errorCode: extra.errorCode }),
    ...(extra.requestId === undefined ? {} : { requestId: extra.requestId }),
  };
}

/** The core view of a stored pending write. */
export function toPendingWrite(r: PendingWriteRecord): PendingWrite {
  return {
    id: r.id,
    tool: r.tool,
    connection: r.connection,
    fingerprint: r.fingerprint,
    summary: r.summary,
    changes: r.changes as PendingWrite['changes'],
    confirmations: r.confirmations as PendingWrite['confirmations'],
    notes: r.notes,
    targets: r.targets,
    operation: r.operation,
    status: r.status,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    ...(r.approvedVia === undefined ? {} : { approvedVia: r.approvedVia }),
    ...(r.outcome === undefined ? {} : { outcome: r.outcome }),
  };
}

export interface StorageApprovalsOptions {
  readonly storage: Storage;
  readonly config: AppConfig;
  readonly clock: { now(): number };
  readonly random: { bytes(n: number): Uint8Array };
  readonly caller: WriteCaller;
  readonly policy: 'panel' | 'client';
}

/** The write pipeline of one MCP request, bound to its person, token, workspace and grant. */
export function storageWriteApprovals(o: StorageApprovalsOptions): WriteApprovals {
  const { storage, config, clock, caller } = o;
  const scope: PendingWriteScope = {
    userId: caller.userId,
    tokenId: caller.tokenId,
    workspaceId: caller.workspaceId,
  };
  const limits = writeLimits(config, caller.grantId);
  const known = async (id: string): Promise<PendingWriteRecord> => {
    const r = await storage.pendingWrites.get(id, scope);
    if (r === undefined) throw new Error('write approvals: unknown pending write');
    return r;
  };
  return {
    policy: o.policy,
    priceChangePct: config.writes?.priceChangePct ?? DEFAULT_PRICE_CHANGE_PCT,
    carrierDomains: config.writes?.carrierDomains ?? [],
    approvalUrl: (id) => approvalLink(config, id),

    async propose(p: Proposal, ctx: ToolContext) {
      const now = clock.now();
      const id = Array.from(o.random.bytes(16), (b) => b.toString(16).padStart(2, '0')).join('');
      const expiresAt = now + PENDING_TTL_MS;
      const stored = {
        id,
        tool: p.tool,
        operation: p.operation,
        fingerprint: p.fingerprint,
        targets: p.targets,
      };
      try {
        await storage.pendingWrites.create(
          {
            ...stored,
            userId: caller.userId,
            tokenId: caller.tokenId,
            workspaceId: caller.workspaceId,
            grantId: caller.grantId,
            connection: p.connection,
            summary: p.summary,
            changes: p.changes,
            confirmations: p.confirmations,
            notes: p.notes,
            request: p.request,
            expiresAt,
          },
          now,
          {
            maxPending: MAX_PENDING_PER_PERSON,
            audit: writeAuditRow('write.proposed', stored, caller, now, { requestId: ctx.requestId }),
          },
        );
      } catch (error) {
        if (error instanceof StorageError && error.message === 'pending-cap')
          throw new MbError(
            ErrorCode.WriteLimit,
            'Too many changes are waiting for approval; nothing was proposed.',
            {
              hint: 'Ask the person to approve or decline the pending ones (/account/approvals), or wait for them to expire.',
            },
          );
        if (error instanceof StorageError && error.message === 'access-ended')
          throw new MbError(
            ErrorCode.WritesOff,
            'Your access to this workspace ended while the call ran; nothing was proposed or sent.',
            { hint: 'Ask an owner or admin of the server whether your access or token was removed.' },
          );
        throw error;
      }
      return { id, expiresAt };
    },

    async get(id) {
      const r = await storage.pendingWrites.get(id, scope);
      return r === undefined ? undefined : toPendingWrite(r);
    },

    async decide(id, decision, ctx) {
      const now = clock.now();
      const p = await storage.pendingWrites.get(id, scope);
      if (p === undefined) return 'not_pending';
      if (decision === 'approve' && o.policy !== 'client') return 'policy';
      const audit = writeAuditRow(
        decision === 'approve' ? 'write.approved' : 'write.declined',
        p,
        caller,
        now,
        {
          via: 'client',
          requestId: ctx.requestId,
        },
      );
      return storage.pendingWrites.decide(id, scope, decision, 'client', now, limits, { audit });
    },

    async claim(id, fingerprint, ctx) {
      const now = clock.now();
      // Unknown is "not approved"; a storage failure surfaces as an error (nothing is sent either way).
      const p = await storage.pendingWrites.get(id, scope);
      if (p === undefined) return 'not_approved';
      // The intent row is part of the claim's own batch: when it cannot be written the claim does not happen, so the
      // request is not sent (fail closed). A storage failure here surfaces as an error to the runner.
      return storage.pendingWrites.claim(id, scope, fingerprint, now, {
        audit: writeAuditRow('write.intent', p, caller, now, { requestId: ctx.requestId }),
      });
    },

    async finish(id, outcome, errorCode, ctx) {
      const now = clock.now();
      const p = await storage.pendingWrites.get(id, scope);
      if (p === undefined) return;
      await storage.pendingWrites.finish(id, scope, outcome, errorCode, now, {
        audit: writeAuditRow('write.outcome', p, caller, now, {
          outcome,
          errorCode,
          requestId: ctx.requestId,
        }),
      });
    },

    async remaining(): Promise<WriteAllowance> {
      return storage.pendingWrites.remaining(limits, clock.now());
    },
  };
}
