// SPDX-License-Identifier: Apache-2.0
// Master-key rotation on a Cron Trigger (P3-08, ADR-0021). While `MB_MASTER_KEY_PREVIOUS` is set, each run re-wraps a few
// credentials that are still on an older key version and records where it stopped in the `rotation.status` setting, so
// the next run resumes there. The budget is small on purpose: the Free plan allows 10 ms of CPU per Cron invocation
// and 50 D1 queries per invocation (D1 queries count toward the subrequest limit), so a run examines at most
// ROTATE_PER_RUN credentials: two D1 queries each (`updateSealed` reads the row, then writes it with a guard), plus one
// to read the status, one to list and one to save it: 2n + 3 in all. What cannot be re-wrapped (a key version the Worker does
// not have, a record that does not open) is listed in the status, logged by id and label, and never skipped silently.
import { ROTATION_STATUS_KEY, type RotationStatus, rotateCredentials } from '@mirakl-bridge/auth';
import type { WorkerRuntime } from './boot.ts';

/** Credentials examined per run. Each costs two D1 queries and two AES-GCM operations; a run costs 2n + 3 queries. */
export const ROTATE_PER_RUN = 8;
/** The failed list kept in the status. */
export const MAX_LISTED_FAILURES = 50;
/** After a pass that ended with credentials that could not be re-wrapped, the next pass waits this long unless the
 * set of known keys changes (a missing previous key was added). */
export const RETRY_AFTER_ATTENTION_MS = 60 * 60 * 1000;

export type RotationReport =
  | { readonly ran: false; readonly reason: 'no-previous-key' | 'complete' | 'waiting' }
  | { readonly ran: true; readonly status: RotationStatus };

export function parseStatus(text: string | undefined): RotationStatus | undefined {
  if (text === undefined) return undefined;
  try {
    const v = JSON.parse(text) as RotationStatus;
    return v.version === 1 && ['running', 'complete', 'attention'].includes(v.state) ? v : undefined;
  } catch {
    return undefined;
  }
}

const sameKeys = (a: readonly number[], b: readonly number[]): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

export async function rotateOnce(runtime: WorkerRuntime, now: number): Promise<RotationReport> {
  const { storage, keyring, config, logger } = runtime;
  if (config.masterKeyPrevious === undefined) return { ran: false, reason: 'no-previous-key' };
  const current = keyring.current.version;
  const keys = keyring.versions();
  const stored = parseStatus(await storage.settings.get(ROTATION_STATUS_KEY));

  let prior: RotationStatus | undefined = stored;
  const sameSetup = stored !== undefined && stored.currentVersion === current && sameKeys(stored.keys, keys);
  if (stored !== undefined && sameSetup && stored.state === 'complete')
    return { ran: false, reason: 'complete' };
  if (
    stored !== undefined &&
    sameSetup &&
    stored.state === 'attention' &&
    now - stored.updatedAt < RETRY_AFTER_ATTENTION_MS
  )
    return { ran: false, reason: 'waiting' };
  // A finished pass, or a pass started under other keys, starts over.
  if (stored === undefined || !sameSetup || stored.state !== 'running') prior = undefined;

  const result = await rotateCredentials(storage, keyring, {
    batchSize: ROTATE_PER_RUN,
    maxRows: ROTATE_PER_RUN,
    ...(prior?.cursor === undefined ? {} : { after: prior.cursor }),
  });
  // Deduplicated by id: overlapping or crashed runs can see the same row twice, and the status is last-writer-wins.
  const byId = new Map<string, { id: string; name: string; code: (typeof result.failed)[number]['code'] }>();
  for (const f of [
    ...(prior?.failed ?? []),
    ...result.failed.map((f) => ({ id: f.id, name: f.name, code: f.code })),
  ])
    byId.set(f.id, f);
  const failed = [...byId.values()];
  for (const f of result.failed)
    logger.warn('key rotation: a credential could not be re-wrapped', {
      credentialId: f.id,
      credential: f.name,
      code: f.code,
    });
  const failedCount = failed.length;
  const rewrapped = (prior?.rewrapped ?? 0) + result.rewrapped;
  const status: RotationStatus = {
    version: 1,
    state: !result.complete ? 'running' : failedCount === 0 ? 'complete' : 'attention',
    currentVersion: current,
    keys,
    startedAt: prior?.startedAt ?? now,
    updatedAt: now,
    rewrapped,
    failedCount,
    failed: failed.slice(0, MAX_LISTED_FAILURES),
    ...(result.next === undefined ? {} : { cursor: result.next }),
  };
  await storage.settings.set(ROTATION_STATUS_KEY, JSON.stringify(status));
  if (status.state !== 'running') {
    // One audit row per finished pass: how many moved and whether any is left unreadable.
    await storage.audit.append({
      at: now,
      kind: 'admin',
      action: 'key.rotate',
      outcome: status.state === 'complete' ? 'ok' : 'error',
      ...(status.state === 'attention' ? { errorCode: 'MB_KEY_UNREADABLE' } : {}),
    });
    logger.info('key rotation pass finished', {
      state: status.state,
      rewrapped,
      unreadable: failedCount,
      currentVersion: current,
    });
  }
  return { ran: true, status };
}
