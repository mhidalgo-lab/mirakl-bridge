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

export async function purgeOnce(runtime: WorkerRuntime, now: number): Promise<PurgeReport> {
  const { storage, config } = runtime;
  const before = now - config.app.auditRetentionDays * DAY_MS;
  let auditDeleted = 0;
  let limitRowsDeleted = 0;
  let more = false;
  for (let pass = 0; pass < PURGE_MAX_BATCHES; pass++) {
    const n = await storage.audit.purge(before, PURGE_BATCH);
    auditDeleted += n;
    if (n < PURGE_BATCH) break;
    if (pass === PURGE_MAX_BATCHES - 1) more = true;
  }
  for (let pass = 0; pass < PURGE_MAX_BATCHES; pass++) {
    const n = await storage.limits.purge(now, PURGE_BATCH);
    limitRowsDeleted += n;
    // `purge` deletes up to PURGE_BATCH per kind (three kinds): fewer than one full batch means nothing is left.
    if (n < PURGE_BATCH) break;
    if (pass === PURGE_MAX_BATCHES - 1) more = true;
  }
  return { auditDeleted, limitRowsDeleted, more };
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
