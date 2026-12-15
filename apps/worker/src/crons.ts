// SPDX-License-Identifier: Apache-2.0
// The Cron Triggers of the Worker (ADR-0021). No imports: the setup script reads these too.

/** Daily: audit and limit-row purge, the expired bootstrap code, and one rotation step. */
export const PURGE_CRON = '17 3 * * *';
/** Every ten minutes: one rotation step, which does nothing (no D1 query) unless MB_MASTER_KEY_PREVIOUS is set. */
export const ROTATE_CRON = '*/10 * * * *';
export const CRONS: readonly string[] = [PURGE_CRON, ROTATE_CRON];
