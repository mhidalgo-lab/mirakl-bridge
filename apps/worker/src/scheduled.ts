// SPDX-License-Identifier: Apache-2.0
// Housekeeping on a Cron Trigger: the audit retention purge, expired limit rows, expired sessions, dead OAuth codes and tokens and an expired bootstrap code (the
// `serve` command does the same on a timer), and a step of master-key rotation (rotation.ts). Each run deletes in small
// batches and stops after a bounded number of them, so one run stays within the per-invocation limits of the Free plan
// (at most 20 purge queries, 3 for expired sessions, 2 for OAuth codes, tokens and unused DCR clients, 2 for dead tokens, 1 for pending writes,
// 1 for the bootstrap code, and 2n + 3 = 19 for a rotation step of 8 credentials: 48 in all; a batch of statements is
// one query, so `limits.purge`, `oauth.purge` and `tokens.purgeDead` are one each per pass); what is left waits for the
// next run.
import type { WorkerRuntime } from './boot.ts';
import { purgesOn } from './crons.ts';
import { rotateOnce } from './rotation.ts';

/** Rows per DELETE and DELETEs per kind and run. */
export const PURGE_BATCH = 500;
export const PURGE_MAX_BATCHES = 10;
/** DELETEs of expired sessions per run (ADR-0022): one query each, so the run's budget stays under 45 (ADR-0021). */
export const SESSION_PURGE_MAX_BATCHES = 3;
/** DELETEs of dead tokens (revoked or expired before the audit retention) per run: one query each (ADR-0021 budget). */
export const TOKEN_PURGE_MAX_BATCHES = 2;
/** Passes of `oauth.purge` (codes, tokens, unused DCR clients in one batch) per run: one query each (ADR-0021 budget). */
export const OAUTH_PURGE_MAX_BATCHES = 2;
/** DELETEs of ended or expired pending writes per run (ADR-0024): one query, so the run's budget stays under 50. */
export const PENDING_WRITE_PURGE_MAX_BATCHES = 1;
/** A DCR client nobody consented to within this long is deleted (ADR-0023). */
const UNUSED_DCR_MS = 86_400_000;
const DEFAULT_SESSION_IDLE_MS = 30 * 60_000;

const DAY_MS = 86_400_000;

export interface PurgeReport {
  readonly auditDeleted: number;
  readonly limitRowsDeleted: number;
  readonly sessionsDeleted: number;
  readonly tokensDeleted: number;
  readonly oauthDeleted: number;
  readonly pendingWritesDeleted: number;
  readonly bootstrapCodePurged: boolean;
  /** A batch came back full on the last allowed pass: more rows wait for the next run. */
  readonly more: boolean;
}

export interface PurgeBounds {
  readonly batch: number;
  readonly maxBatches: number;
}

/** Deletes in batches until a batch comes back short or the run's batches are used up. */
async function drain(
  purge: (max: number) => Promise<number>,
  bounds: PurgeBounds,
): Promise<[number, boolean]> {
  let deleted = 0;
  for (let pass = 0; pass < bounds.maxBatches; pass++) {
    const n = await purge(bounds.batch);
    deleted += n;
    if (n < bounds.batch) return [deleted, false];
  }
  return [deleted, true];
}

/**
 * One run of the purge. The parts fail separately: a failed audit purge still lets expired limit rows and an expired
 * bootstrap code go, and the first error is thrown after every part has been tried.
 */
export async function purgeOnce(
  runtime: WorkerRuntime,
  now: number,
  bounds: PurgeBounds = { batch: PURGE_BATCH, maxBatches: PURGE_MAX_BATCHES },
): Promise<PurgeReport> {
  const { storage, config } = runtime;
  const before = now - config.app.auditRetentionDays * DAY_MS;
  let failure: unknown;
  let audit: [number, boolean] = [0, false];
  let limits: [number, boolean] = [0, false];
  try {
    audit = await drain((max) => storage.audit.purge(before, max), bounds);
  } catch (error) {
    failure = error;
  }
  try {
    // `limits.purge` deletes up to `max` rows of each of its three kinds: fewer than `max` in all means none is left.
    limits = await drain((max) => storage.limits.purge(now, max), bounds);
  } catch (error) {
    failure ??= error;
  }
  let sessions: [number, boolean] = [0, false];
  try {
    const idleBefore = now - (config.app.identity?.sessionIdleMs ?? DEFAULT_SESSION_IDLE_MS);
    sessions = await drain((max) => storage.sessions.purge(now, idleBefore, max), {
      batch: bounds.batch,
      maxBatches: Math.min(bounds.maxBatches, SESSION_PURGE_MAX_BATCHES),
    });
  } catch (error) {
    failure ??= error;
  }
  let oauth: [number, boolean] = [0, false];
  try {
    // Before the dead tokens: OAuth codes and tokens reference their device.
    oauth = await drain((max) => storage.oauth.purge(now, before, now - UNUSED_DCR_MS, max), {
      batch: bounds.batch,
      maxBatches: Math.min(bounds.maxBatches, OAUTH_PURGE_MAX_BATCHES),
    });
  } catch (error) {
    failure ??= error;
  }
  let tokens: [number, boolean] = [0, false];
  try {
    tokens = await drain((max) => storage.tokens.purgeDead(before, max), {
      batch: bounds.batch,
      maxBatches: Math.min(bounds.maxBatches, TOKEN_PURGE_MAX_BATCHES),
    });
  } catch (error) {
    failure ??= error;
  }
  let pendingWrites: [number, boolean] = [0, false];
  try {
    pendingWrites = await drain((max) => storage.pendingWrites.purge(now, max), {
      batch: bounds.batch,
      maxBatches: Math.min(bounds.maxBatches, PENDING_WRITE_PURGE_MAX_BATCHES),
    });
  } catch (error) {
    failure ??= error;
  }
  let bootstrapCodePurged = false;
  try {
    bootstrapCodePurged = await storage.bootstrap.purge(now);
  } catch (error) {
    failure ??= error;
  }
  if (failure !== undefined) throw failure;
  return {
    auditDeleted: audit[0],
    limitRowsDeleted: limits[0],
    sessionsDeleted: sessions[0],
    tokensDeleted: tokens[0],
    oauthDeleted: oauth[0],
    pendingWritesDeleted: pendingWrites[0],
    bootstrapCodePurged,
    more: audit[1] || limits[1] || sessions[1] || oauth[1] || tokens[1] || pendingWrites[1],
  };
}

export async function runScheduled(
  runtime: WorkerRuntime,
  controller: { readonly cron: string; readonly scheduledTime: number },
): Promise<void> {
  const { logger } = runtime;
  const now = runtime.deps.clock.now();
  let failure: unknown;
  // Every run does a rotation step; the 03:00 UTC run (and a run of any other cron string) purges too. One job
  // failing never stops the other: the error is thrown at the end so the invocation shows as failed.
  if (purgesOn(controller.cron, controller.scheduledTime)) {
    try {
      const report = await purgeOnce(runtime, now);
      logger.info('scheduled purge', {
        cron: controller.cron,
        auditDeleted: report.auditDeleted,
        limitRowsDeleted: report.limitRowsDeleted,
        sessionsDeleted: report.sessionsDeleted,
        tokensDeleted: report.tokensDeleted,
        oauthDeleted: report.oauthDeleted,
        pendingWritesDeleted: report.pendingWritesDeleted,
        bootstrapCodePurged: report.bootstrapCodePurged,
        more: report.more,
      });
    } catch (error) {
      logger.error('scheduled purge failed', { error: error instanceof Error ? error.name : 'error' });
      failure = error;
    }
  }
  try {
    const report = await rotateOnce(runtime, now);
    if (report.ran)
      logger.info('scheduled key rotation', {
        cron: controller.cron,
        state: report.status.state,
        rewrapped: report.status.rewrapped,
        unreadable: report.status.failedCount,
      });
  } catch (error) {
    logger.error('scheduled key rotation failed', { error: error instanceof Error ? error.name : 'error' });
    failure ??= error;
  }
  if (failure !== undefined) throw failure;
}
