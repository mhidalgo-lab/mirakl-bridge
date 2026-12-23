// SPDX-License-Identifier: Apache-2.0
// Shortens a tool's request chain (P9-03): independent reads are sent side by side, then handed to the caller one by
// one in its own order, so the code that consumes them, and its handling of each failure, is the sequential one.
// It stays sequential whenever side by side could give another answer or spend what one-by-one would have saved.
import type { ToolContext } from '../context.ts';
import { ErrorCode, isMbError } from '../errors.ts';
import { DEFAULT_MAX_ATTEMPTS } from './client.ts';
import type { Connection } from './connection.ts';

export type Read<T> = () => Promise<T>;

/**
 * Response bytes one call may hold by reading ahead, unless the host sets `readAheadBytes`: what was read ahead stays
 * in memory until its turn, and the parsed form takes several times the bytes. Reading ahead only when every read, each
 * at `maxResponseBytes`, fits.
 */
export const READ_AHEAD_BYTES: number = 24 * 1024 * 1024;

/**
 * The shared gate refused for a reason that ends when this call's other reads do (no free slot, or the pause after one
 * of them was rate limited) and the refused read had sent nothing, so running it again sends nothing twice.
 */
const heldBack = (error: unknown): boolean =>
  isMbError(error) &&
  error.code === ErrorCode.RateLimited &&
  (error.requestsSent ?? 0) === 0 &&
  (error.details?.['limit'] === 'concurrency' || error.details?.['limit'] === 'backoff');

/** A `CallResult` answered by the query cache: it says nothing about the credential or the instance now. */
const fromCache = (value: unknown): boolean => (value as { attempts?: number } | undefined)?.attempts === 0;

/**
 * Starts `reads` ahead, at most `ctx.services.callConcurrency` at a time, waits until all it started have ended, and
 * returns reads that replay the outcomes. A read that was not started is returned as it came and runs when called.
 * Each read makes one `callMirakl` with `conn`.
 *
 * - The responses read ahead must fit {@link READ_AHEAD_BYTES}.
 * - The budget must hold every attempt of every read sent side by side, with one request to spare; otherwise a retry of
 *   one read could take the request another read had, and a different part would be skipped.
 * - Unless an earlier read of this call already succeeded (`proven`), reads run one at a time until one was really
 *   answered by Mirakl (not by the cache): a refused credential, a paused one, an unreachable instance or a failing
 *   token exchange then costs what it did one by one.
 * - After a failure no further read is started ahead, nor when `goOn` says the first answer ends the call (only
 *   without `proven`).
 * - A read the shared gate held back before it sent anything is run again when its turn comes.
 */
export async function readAhead<T>(
  ctx: ToolContext,
  conn: Connection,
  reads: readonly Read<T>[],
  options: { readonly proven?: boolean; readonly goOn?: (first: T) => boolean } = {},
): Promise<Read<T>[]> {
  const out = [...reads];
  const width = ctx.services.callConcurrency ?? 1;
  if (width < 2 || reads.length < 2) return out;
  if (reads.length * ctx.limits.maxResponseBytes > (ctx.services.readAheadBytes ?? READ_AHEAD_BYTES))
    return out;
  let next = 0;
  let failed = false;
  let proven = options.proven === true;
  const start = async (): Promise<void> => {
    const i = next++;
    const read = reads[i] as Read<T>;
    try {
      const value = await read();
      out[i] = () => Promise.resolve(value);
      if (!fromCache(value)) proven = true;
      if (i === 0 && options.goOn?.(value) === false) failed = true;
    } catch (error) {
      failed = true;
      if (!heldBack(error)) out[i] = () => Promise.reject(error);
    }
  };
  while (!proven && !failed && next < reads.length) await start();
  // An OAuth token that is not kept (it lives too briefly) is exchanged again before every attempt.
  const perAttempt =
    conn.auth.kind === 'oauth2' && ctx.services.tokenCache.get(conn.credentialId) === undefined ? 2 : 1;
  if (ctx.budget.remaining <= (reads.length - next) * DEFAULT_MAX_ATTEMPTS * perAttempt) return out;
  const worker = async (): Promise<void> => {
    while (!failed && next < reads.length) await start();
  };
  await Promise.all(Array.from({ length: width }, worker));
  return out;
}

/** A read with its name, and whether it will be made at all (granted, and applies to this credential). */
export type NamedRead<T> = readonly [name: string, due: boolean, read: Read<T>];

/** `readAhead` over named reads: those not due are never sent ahead. Returns how to take one by its name. */
export async function readAheadByName<T>(
  ctx: ToolContext,
  conn: Connection,
  planned: readonly NamedRead<T>[],
  goOn?: (name: string, first: T) => boolean,
): Promise<(name: string) => Promise<T>> {
  const due = planned.filter(([, isDue]) => isDue);
  const first = due[0]?.[0] ?? '';
  const ahead = await readAhead(
    ctx,
    conn,
    due.map(([, , read]) => read),
    goOn === undefined ? {} : { goOn: (value) => goOn(first, value) },
  );
  const reads = new Map(planned.map(([name, , read]) => [name, read]));
  for (const [i, [name]] of due.entries()) reads.set(name, ahead[i] as Read<T>);
  return (name) => (reads.get(name) as Read<T>)();
}
