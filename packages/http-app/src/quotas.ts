// SPDX-License-Identifier: Apache-2.0
// Quotas on the MCP route (ADR-0028): one atomic check-and-charge before a tool call, the reservation of its declared
// upstream cost replaced by what it really made in the same storage batch as its audit row, and the refusal.
import { ErrorCode, type Logger, MbError, type QuotaStatus, type ToolDefinition } from '@mirakl-bridge/core';
import {
  type AccessRow,
  effectiveQuotas,
  type NewAuditRecord,
  NO_USAGE,
  type QuotaCounts,
  type QuotaField,
  type QuotaSettings,
  quotaPeriods,
  type Storage,
} from '@mirakl-bridge/storage';
import { appendAudit, type ToolAuditContext } from './audit.ts';

const FIELDS: Readonly<
  Record<
    QuotaField,
    { metric: QuotaStatus['metric']; period: QuotaStatus['period']; count: keyof QuotaCounts }
  >
> = {
  callsPerDay: { metric: 'calls', period: 'day', count: 'callsDay' },
  callsPerMonth: { metric: 'calls', period: 'month', count: 'callsMonth' },
  upstreamPerDay: { metric: 'upstream', period: 'day', count: 'upstreamDay' },
  upstreamPerMonth: { metric: 'upstream', period: 'month', count: 'upstreamMonth' },
};

/** What is left of each quota that is set, given the counts. */
export function quotaStatus(limits: QuotaSettings, usage: QuotaCounts, now: number): QuotaStatus[] {
  const periods = quotaPeriods(now);
  return (Object.keys(FIELDS) as QuotaField[]).flatMap((field) => {
    const limit = limits[field];
    if (limit === undefined) return [];
    const { metric, period, count } = FIELDS[field];
    return [
      {
        metric,
        period,
        limit,
        remaining: Math.max(0, limit - usage[count]),
        resetsAt: period === 'day' ? periods.nextDay : periods.nextMonth,
      },
    ];
  });
}

const iso = (ms: number): string => new Date(ms).toISOString().replace('.000Z', 'Z');

/**
 * The refusal of a call that no longer fits. Of the quotas without room it names the one that resets last: until then
 * the call keeps failing. Undefined when every quota has room after all (a reservation was given back meanwhile).
 */
export function quotaRefusal(status: readonly QuotaStatus[], cost: number): MbError | undefined {
  const full = status
    .filter((q) => (q.metric === 'calls' ? q.remaining < 1 : cost > 0 && q.remaining < cost))
    .sort((a, b) => b.resetsAt - a.resetsAt)[0];
  if (full === undefined) return undefined;
  const period = full.period === 'day' ? 'daily' : 'monthly';
  const what = full.metric === 'calls' ? 'tool call' : 'Mirakl request';
  const message =
    full.metric === 'upstream' && full.remaining > 0
      ? `This tool may make up to ${cost} Mirakl requests and your ${period} quota of ${full.limit} on this workspace has ${full.remaining} left. It resets at ${iso(full.resetsAt)}.`
      : `Your ${period} ${what} quota on this workspace is used up (limit ${full.limit}). It resets at ${iso(full.resetsAt)}.`;
  return new MbError(ErrorCode.QuotaExceeded, message, {
    hint: 'Wait until it resets, or ask an administrator of this server to raise the quota.',
    details: { quota: `${full.metric} per ${full.period}`, limit: full.limit, resetsAt: iso(full.resetsAt) },
    localDetails: true,
  });
}

export type QuotaGate =
  | {
      readonly allowed: true;
      readonly status: readonly QuotaStatus[];
      /** Records what the call made and its audit row, in one batch. Never throws. */
      settle(upstreamRequests: number, row: NewAuditRecord): Promise<void>;
      /** Gives the reservation back if `settle` was never called. Never throws. */
      release(): Promise<void>;
    }
  | { readonly allowed: false; readonly error: MbError };

/**
 * Charges one call of `tool` to the caller's grant. Undefined when the grant has no quota (no storage is touched).
 * Throws when storage does: the caller refuses the request.
 */
export async function openQuota(
  storage: Storage,
  logger: Logger,
  grant: { readonly row: AccessRow; readonly tool: ToolDefinition },
  now: number,
): Promise<QuotaGate | undefined> {
  const { row, tool } = grant;
  const limits = effectiveQuotas(row.workspace.quotas, row.grant.quotas);
  if (Object.keys(limits).length === 0) return undefined;
  const charge = await storage.quotas.charge(row.grant.id, limits, tool.cost, now);
  if (!charge.charged) {
    const usage = (await storage.quotas.usage([row.grant.id], now)).get(row.grant.id) ?? NO_USAGE;
    const error = quotaRefusal(quotaStatus(limits, usage, now), tool.cost);
    // Room appeared between the two statements: not a quota refusal, so say "try again".
    if (error === undefined) throw new Error('quota changed while it was checked');
    return { allowed: false, error };
  }
  let settled = false;
  const settle = async (actual: number, audit?: NewAuditRecord): Promise<void> => {
    const delta = actual - (settled ? 0 : tool.cost);
    settled = true;
    try {
      if (delta !== 0) await storage.quotas.settle(row.grant.id, charge.day, delta, audit);
      else if (audit !== undefined) await storage.audit.append(audit);
    } catch (error) {
      // The reservation stays: the count errs on the side of the quota.
      logger.error('could not record a call against its quota', { error });
    }
  };
  return {
    allowed: true,
    status: quotaStatus(limits, charge.usage, now),
    settle,
    release: async () => {
      if (!settled) await settle(0);
    },
  };
}

const AUDIT_WINDOW_MS = 60_000;

/** At most one row per grant and minute, so a client that keeps calling cannot flood the log. Never throws. */
export async function auditQuotaRefusal(
  storage: Storage,
  logger: Logger,
  call: {
    readonly who: ToolAuditContext;
    readonly grantId: string;
    readonly tool: string;
    readonly requestId: string;
  },
  now: number,
): Promise<void> {
  try {
    if (!(await storage.limits.hit(`qa:${call.grantId}`, 1, AUDIT_WINDOW_MS, now)).allowed) return;
  } catch (error) {
    logger.error('could not record a quota refusal', { error });
    return;
  }
  await appendAudit(storage, logger, {
    at: now,
    kind: 'tool',
    action: call.tool,
    outcome: 'refused',
    userId: call.who.userId,
    tokenId: call.who.tokenId,
    workspaceId: call.who.workspaceId,
    errorCode: ErrorCode.QuotaExceeded,
    upstreamRequests: 0,
    requestId: call.requestId,
    ...(call.who.passThrough ? { passThrough: true } : {}),
  });
}
