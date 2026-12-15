// SPDX-License-Identifier: Apache-2.0
// Housekeeping on a Cron Trigger: the audit retention purge and expired limit rows (the `serve` command does the same
// on a timer). Each run deletes in small batches and stops after a bounded number of them, so one run stays within the
// per-invocation limits of the Free plan; what is left waits for the next run.
import type { WorkerRuntime } from './boot.ts';

/** Rows per DELETE and DELETEs per kind and run. */
export const PURGE_BATCH = 500;
export const PURGE_MAX_BATCHES = 10;

const DAY_MS = 86_400_000;

export interface PurgeReport {
  readonly auditDeleted: number;
  readonly limitRowsDeleted: number;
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
 * One run of the purge. The two parts fail separately: a failed audit purge still lets expired limit rows go, and
 * the error is thrown after both have been tried.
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
  if (failure !== undefined) throw failure;
  return { auditDeleted: audit[0], limitRowsDeleted: limits[0], more: audit[1] || limits[1] };
}

export async function runScheduled(
  runtime: WorkerRuntime,
  controller: { readonly cron: string; readonly scheduledTime: number },
): Promise<void> {
  const report = await purgeOnce(runtime, runtime.deps.clock.now());
  runtime.logger.info('scheduled purge', {
    cron: controller.cron,
    auditDeleted: report.auditDeleted,
    limitRowsDeleted: report.limitRowsDeleted,
    more: report.more,
  });
}
