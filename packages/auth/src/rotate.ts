// SPDX-License-Identifier: Apache-2.0
// Master-key rotation (P2-03): re-wrap every data key under the current master key, in resumable batches. Interrupting
// (abort, crash, error) is safe: each row is updated on its own and rows already on the current key are not listed again.
// A row that cannot be re-wrapped (a key version that is not configured, a record that does not open) is reported and
// skipped: one bad row never stops the others. A row changed while the run was reading it is left alone.
import { type Storage, StorageError } from '@mirakl-bridge/storage';
import { credentialAad } from './aad.ts';
import { KeyError, type KeyErrorCode, type Keyring } from './keyring.ts';
import { rewrap } from './seal.ts';

export interface RotateOptions {
  /** Rows per page, 1-100; default 50. */
  batchSize?: number;
  onProgress?: (p: { done: number; remaining?: number }) => void;
  signal?: AbortSignal;
  /** Continue after this cursor (the `next` of an earlier bounded run). */
  after?: string;
  /**
   * Examine at most this many credentials, then stop and return a cursor. For hosts with a per-invocation budget (the
   * Worker's scheduled job); absent, the run goes to the end.
   */
  maxRows?: number;
}

/**
 * A credential that could not be re-wrapped: its id and why. `message` and `hint` are the `KeyError`'s own text, which
 * names environment variables and versions and never any key material.
 */
export interface RotateFailure {
  readonly id: string;
  /** The credential's label (not a secret), so an administrator can find it. */
  readonly name: string;
  readonly code: KeyErrorCode;
  readonly message: string;
  readonly hint: string;
}

export interface RotateResult {
  readonly rewrapped: number;
  readonly failed: readonly RotateFailure[];
  /** True when the whole list was examined; false when the run stopped at `maxRows` or was aborted. */
  readonly complete: boolean;
  /** Where a bounded run stopped: pass it as `after` to continue. Absent when complete or aborted. */
  readonly next?: string;
}

/**
 * What a scheduled rotation leaves for administrators (the `settings` row `rotation.status`, read by
 * `GET /admin/api/v1/key-rotation`, ADR-0021). Ids, labels and codes only, never a key or a secret.
 */
export const ROTATION_STATUS_KEY = 'rotation.status';
export interface RotationStatus {
  readonly version: 1;
  /** running: a pass is in progress; complete: every credential is on the current key; attention: a pass ended with
   * credentials that could not be re-wrapped (listed). */
  readonly state: 'running' | 'complete' | 'attention';
  readonly currentVersion: number;
  /** Key versions the server knew when the pass started; a change starts a new pass. */
  readonly keys: readonly number[];
  readonly startedAt: number;
  readonly updatedAt: number;
  /** Re-wrapped in this pass. */
  readonly rewrapped: number;
  readonly failedCount: number;
  /** At most 50 of them. */
  readonly failed: readonly { readonly id: string; readonly name: string; readonly code: KeyErrorCode }[];
  readonly cursor?: string;
}

export async function rotateCredentials(
  storage: Pick<Storage, 'credentials'>,
  keyring: Keyring,
  options: RotateOptions = {},
): Promise<RotateResult> {
  const limit = Math.min(100, Math.max(1, Math.trunc(options.batchSize ?? 50)));
  const failed: RotateFailure[] = [];
  let done = 0;
  let after: string | undefined = options.after;
  let budget = options.maxRows === undefined ? Number.POSITIVE_INFINITY : Math.max(1, options.maxRows);
  for (;;) {
    if (options.signal?.aborted) break;
    const page = await storage.credentials.listNotWrappedWith(keyring.current.version, {
      limit: Math.min(limit, budget),
      ...(after !== undefined ? { after } : {}),
    });
    for (const credential of page.items) {
      if (options.signal?.aborted) return { rewrapped: done, failed, complete: false };
      budget--;
      try {
        const sealed = await rewrap(keyring, credential.sealed, credentialAad(credential));
        // Only while the row still holds what was re-wrapped: a secret replaced meanwhile is newer and stays.
        const applied = await storage.credentials.updateSealed(credential.id, sealed, undefined, {
          expect: credential.sealed,
        });
        if (!applied) continue; // changed meanwhile: not counted; listed again by the next run if still on an old key
      } catch (error) {
        if (error instanceof KeyError) {
          failed.push({
            id: credential.id,
            name: credential.name,
            code: error.code,
            message: error.message,
            hint: error.hint,
          });
          continue;
        }
        if (error instanceof StorageError && error.code === 'not-found') continue; // deleted meanwhile
        throw error;
      }
      done++;
      options.onProgress?.({ done });
    }
    if (page.next === undefined) return { rewrapped: done, failed, complete: true };
    after = page.next;
    if (budget <= 0) return { rewrapped: done, failed, complete: false, next: after };
  }
  return { rewrapped: done, failed, complete: false };
}
