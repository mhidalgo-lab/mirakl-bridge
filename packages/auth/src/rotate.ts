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
}

/**
 * A credential that could not be re-wrapped: its id and why. `message` and `hint` are the `KeyError`'s own text, which
 * names environment variables and versions and never any key material.
 */
export interface RotateFailure {
  readonly id: string;
  readonly code: KeyErrorCode;
  readonly message: string;
  readonly hint: string;
}

export interface RotateResult {
  readonly rewrapped: number;
  readonly failed: readonly RotateFailure[];
}

export async function rotateCredentials(
  storage: Pick<Storage, 'credentials'>,
  keyring: Keyring,
  options: RotateOptions = {},
): Promise<RotateResult> {
  const limit = Math.min(100, Math.max(1, Math.trunc(options.batchSize ?? 50)));
  const failed: RotateFailure[] = [];
  let done = 0;
  let after: string | undefined;
  for (;;) {
    if (options.signal?.aborted) break;
    const page = await storage.credentials.listNotWrappedWith(keyring.current.version, {
      limit,
      ...(after !== undefined ? { after } : {}),
    });
    for (const credential of page.items) {
      if (options.signal?.aborted) return { rewrapped: done, failed };
      try {
        const sealed = await rewrap(keyring, credential.sealed, credentialAad(credential));
        // Only while the row still holds what was re-wrapped: a secret replaced meanwhile is newer and stays.
        const applied = await storage.credentials.updateSealed(credential.id, sealed, undefined, {
          expect: credential.sealed,
        });
        if (!applied) continue; // changed meanwhile: not counted; listed again by the next run if still on an old key
      } catch (error) {
        if (error instanceof KeyError) {
          failed.push({ id: credential.id, code: error.code, message: error.message, hint: error.hint });
          continue;
        }
        if (error instanceof StorageError && error.code === 'not-found') continue; // deleted meanwhile
        throw error;
      }
      done++;
      options.onProgress?.({ done });
    }
    if (page.next === undefined) break;
    after = page.next;
  }
  return { rewrapped: done, failed };
}
