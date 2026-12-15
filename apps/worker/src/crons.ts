// SPDX-License-Identifier: Apache-2.0
// The Cron Trigger of the Worker (ADR-0021). No imports: the setup script reads these too.

/**
 * One Cron Trigger, every ten minutes: a rotation step (no D1 query beyond boot unless MB_MASTER_KEY_PREVIOUS is set)
 * and, once a day in the 03:00 UTC run, the purge. One trigger, not two: the Workers Free plan allows 5 Cron Triggers
 * per account, and an account often runs other Workers.
 */
export const SCHEDULE_CRON = '*/10 * * * *';
export const CRONS: readonly string[] = [SCHEDULE_CRON];

/** The UTC hour whose first run does the daily purge. */
export const PURGE_HOUR_UTC = 3;

/**
 * Whether a run purges: the first run of the purge hour (minute 0 to 9) of the regular trigger, and every run of any
 * other cron string (a deployment that kept an older daily cron, or a manual trigger given another or an empty cron).
 * A manual trigger with the regular cron string behaves like a regular run.
 */
export function purgesOn(cron: string, scheduledTime: number): boolean {
  if (cron !== SCHEDULE_CRON) return true;
  const at = new Date(scheduledTime);
  return at.getUTCHours() === PURGE_HOUR_UTC && at.getUTCMinutes() < 10;
}
