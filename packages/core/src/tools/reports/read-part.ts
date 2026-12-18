// SPDX-License-Identifier: Apache-2.0
// Shared by composite reports that say what they read and what they could not (P6-17): one coverage row per part.
import type { ToolContext } from '../../context.ts';
import { ErrorCode, isMbError } from '../../errors.ts';
import { mayRead } from '../common.ts';

export type CoverageStatus = 'read' | 'not granted' | 'unavailable' | 'partial' | 'skipped (budget)';

/** One row per part of a report. Every field is ours (codes and counts), never upstream text. */
export interface CoverageRow {
  readonly part: string;
  readonly tool: string;
  readonly status: CoverageStatus;
  readonly detail: string;
}

export const COVERAGE_COLUMNS: readonly string[] = ['part', 'tool', 'status', 'detail'];

/** What a part's reader returns: the value, and a sentence (ours) when it saw only part of what exists. */
export interface PartRead<T> {
  readonly value: T;
  readonly partial?: string | undefined;
  /** Set (a sentence of ours) when the value is usable but the part's API refused every read: recorded as `unavailable`. */
  readonly unavailable?: string | undefined;
}

/**
 * How a failure that should degrade a part, not abort the report, is recorded: a refusal (403 or 404), a spent budget,
 * a response over the size cap, or a transient failure (rate limit, timeout, 5xx after retries). Undefined for every
 * other failure (auth, aborts, input errors), which propagates. Detail text is ours.
 */
export function degradedOutcome(error: unknown): { status: CoverageStatus; detail: string } | undefined {
  if (!isMbError(error)) return undefined;
  switch (error.code) {
    case ErrorCode.BudgetExhausted:
      return { status: 'skipped (budget)', detail: 'The call budget was used up while reading this part.' };
    case ErrorCode.NotFound:
    case ErrorCode.UpstreamForbidden:
      return {
        status: 'unavailable',
        detail: `Mirakl answered ${error.code}: not found or not allowed for these credentials (the API may not be enabled here).`,
      };
    case ErrorCode.LimitResponseTooLarge:
      return {
        status: 'unavailable',
        detail:
          'The Mirakl response was larger than this server allows, so nothing of this part was read. Narrow the window (a later updated_from) or the shops.',
      };
    case ErrorCode.RateLimited:
    case ErrorCode.UpstreamRateLimited:
    case ErrorCode.UpstreamTimeout:
    case ErrorCode.UpstreamUnavailable:
    case ErrorCode.UpstreamError:
      return {
        status: 'unavailable',
        detail: `This part could not be read now (${error.code}); the parts already read are kept. Run the report again later.`,
      };
    default:
      return undefined;
  }
}

/**
 * Reads one part of a report: only when the caller holds `tool`, only while the call budget has room, and treating
 * a 403 or 404 from an optional API as "unavailable". The outcome is recorded in `coverage`; other failures propagate.
 */
export async function readPart<T>(
  ctx: ToolContext,
  coverage: CoverageRow[],
  part: string,
  tool: string,
  run: () => Promise<PartRead<T>>,
): Promise<T | undefined> {
  const add = (status: CoverageStatus, detail: string) => coverage.push({ part, tool, status, detail });
  if (!mayRead(ctx, tool)) {
    add('not granted', `This connection's grants do not include ${tool}, so this part was not read.`);
    return undefined;
  }
  if (!ctx.budget.canSpend(1)) {
    add('skipped (budget)', 'The call budget was used up before this part.');
    return undefined;
  }
  try {
    const r = await run();
    if (r.unavailable !== undefined) add('unavailable', r.unavailable);
    else if (r.partial === undefined) add('read', 'Read in full.');
    else add('partial', r.partial);
    return r.value;
  } catch (error) {
    const outcome = degradedOutcome(error);
    if (outcome === undefined) throw error;
    add(outcome.status, outcome.detail);
    return undefined;
  }
}

/** True when no part of a report was read at all (every part unavailable, not granted or out of budget). */
export const nothingRead = (coverage: readonly CoverageRow[]): boolean =>
  coverage.length > 0 && coverage.every((c) => c.status !== 'read' && c.status !== 'partial');

/** The one note every report adds when some part was not read in full; undefined when all were. */
export function coverageGapNote(coverage: readonly CoverageRow[]): string | undefined {
  const gaps = coverage.filter((c) => c.status !== 'read');
  if (gaps.length === 0) return undefined;
  return `${gaps.length} of ${coverage.length} part(s) were not fully read (${[...new Set(gaps.map((g) => g.status))].join(', ')}): see coverage.`;
}
