// SPDX-License-Identifier: Apache-2.0
// The audit trail of the MCP route (P2-08): one row per tool call, one per authentication refusal. Rows hold names,
// ids and numbers: never an argument value, an upstream string, a token, a hash or a key. A failed audit write is
// logged and never changes what the caller receives; admin mutations are different: they are written in the same
// batch as the change and are fail closed (P2-09, `MutationOptions.audit`).
import { ErrorCode, type Logger, type ToolCallEvent } from '@mirakl-bridge/core';
import type { NewAuditRecord, Storage } from '@mirakl-bridge/storage';

/** Error codes that are this server refusing the caller (its own limits and grants), recorded as `refused`. */
const REFUSAL_CODES: ReadonlySet<string> = new Set([ErrorCode.RateLimited, ErrorCode.ShopNotGranted]);

export interface ToolAuditContext {
  readonly userId: string;
  readonly tokenId: string;
  readonly workspaceId: string;
  readonly passThrough: boolean;
}

/** The audit row of one finished tool call. */
export function toolAuditRow(event: ToolCallEvent, who: ToolAuditContext, at: number): NewAuditRecord {
  const outcome =
    event.status === 'ok'
      ? 'ok'
      : event.errorCode !== null && REFUSAL_CODES.has(event.errorCode)
        ? 'refused'
        : 'error';
  return {
    at,
    kind: 'tool',
    action: event.tool,
    outcome,
    userId: who.userId,
    tokenId: who.tokenId,
    workspaceId: who.workspaceId,
    argNames: [...event.argNames].sort(),
    ...(event.errorCode === null ? {} : { errorCode: event.errorCode }),
    upstreamRequests: event.upstreamRequests,
    durationMs: event.durationMs,
    requestId: event.requestId,
    ...(who.passThrough ? { passThrough: true } : {}),
  };
}

const TOOL_NAME_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const MAX_REFUSED_ROWS = 20;

/**
 * Names of the tools a JSON-RPC body calls (`tools/call`, single message or batch) that are not among `offered`. The
 * SDK answers those with "tool not found" before any handler runs, so the handler's observer never sees them: the
 * route audits them as refusals (P2-12). A name that is not a well-formed tool name is recorded as `(unknown)`, so a
 * caller cannot write arbitrary text into the audit log. At most 20 per request.
 */
export function unofferedToolCalls(body: unknown, offered: ReadonlySet<string>): string[] {
  const messages = Array.isArray(body) ? body : [body];
  const out: string[] = [];
  for (const m of messages) {
    if (out.length >= MAX_REFUSED_ROWS) break;
    if (m === null || typeof m !== 'object') continue;
    const msg = m as { method?: unknown; params?: unknown };
    if (msg.method !== 'tools/call') continue;
    const name = (msg.params as { name?: unknown } | null | undefined)?.name;
    if (typeof name === 'string' && offered.has(name)) continue;
    out.push(typeof name === 'string' && name.length <= 64 && TOOL_NAME_RE.test(name) ? name : '(unknown)');
  }
  return out;
}

/** The audit row of a call to a tool the caller is not offered. */
export function unofferedToolRow(
  tool: string,
  who: ToolAuditContext,
  at: number,
  requestId: string,
): NewAuditRecord {
  return {
    at,
    kind: 'tool',
    action: tool,
    outcome: 'refused',
    userId: who.userId,
    tokenId: who.tokenId,
    workspaceId: who.workspaceId,
    errorCode: ErrorCode.ToolDisabled,
    upstreamRequests: 0,
    requestId,
    ...(who.passThrough ? { passThrough: true } : {}),
  };
}

/** Appends a row; a failure is logged (redacted) and swallowed. */
export async function appendAudit(storage: Storage, logger: Logger, row: NewAuditRecord): Promise<void> {
  try {
    await storage.audit.append(row);
  } catch (error) {
    logger.error('audit write failed', { action: row.action, kind: row.kind, error });
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_SESSION_IDLE_MS = 30 * 60_000;

/**
 * Deletes audit rows older than `retentionDays`, `batch` rows per storage call so no single statement runs long, and
 * the expired shared-limit rows (windows, leases, back-offs: they only ever grow otherwise) in the same pass.
 * Tokens revoked or expired before the retention window go as well. Sessions past their absolute expiry, or idle longer than `sessionIdleMs`, go in the same pass (ADR-0022). Returns how
 * many audit rows were deleted. The CLI command and a periodic timer of the host call it (P2-08).
 */
export async function purgeAudit(
  storage: Pick<Storage, 'audit' | 'limits'> & {
    readonly sessions?: Storage['sessions'];
    readonly tokens?: Pick<Storage['tokens'], 'purgeDead'>;
    readonly oauth?: Pick<Storage['oauth'], 'purge'>;
  },
  retentionDays: number,
  now: number,
  batch = 1000,
  sessionIdleMs = DEFAULT_SESSION_IDLE_MS,
): Promise<number> {
  if (!Number.isFinite(retentionDays) || retentionDays < 1)
    throw new RangeError('Audit retention must be at least 1 day.');
  if (!Number.isInteger(batch) || batch < 1)
    throw new RangeError('The purge batch must be a positive whole number.');
  const before = now - Math.floor(retentionDays) * DAY_MS;
  let total = 0;
  // Bounded: a database cannot hold more rows than this loop could delete in a realistic run.
  for (let pass = 0; pass < 100_000; pass++) {
    const deleted = await storage.audit.purge(before, batch);
    total += deleted;
    if (deleted < batch) break;
  }
  // Expired limit rows: `batch` per kind per call; a full call means there may be more.
  for (let pass = 0; pass < 100_000; pass++) {
    if ((await storage.limits.purge(now, batch)) < batch) break;
  }
  if (storage.sessions !== undefined)
    for (let pass = 0; pass < 100_000; pass++) {
      if ((await storage.sessions.purge(now, now - sessionIdleMs, batch)) < batch) break;
    }
  // Dead OAuth codes and tokens (before the tokens: they reference their device) and DCR clients nobody consented to
  // within a day (ADR-0023).
  if (storage.oauth !== undefined)
    for (let pass = 0; pass < 100_000; pass++) {
      if ((await storage.oauth.purge(now, before, now - DAY_MS, batch)) < batch) break;
    }
  // Device and admin tokens revoked or expired longer ago than the audit retention: the rows are dead weight.
  if (storage.tokens !== undefined)
    for (let pass = 0; pass < 100_000; pass++) {
      if ((await storage.tokens.purgeDead(before, batch)) < batch) break;
    }
  return total;
}
