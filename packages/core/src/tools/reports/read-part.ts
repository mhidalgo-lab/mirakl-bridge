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
    if (r.partial === undefined) add('read', 'Read in full.');
    else add('partial', r.partial);
    return r.value;
  } catch (error) {
    if (isMbError(error)) {
      if (error.code === ErrorCode.BudgetExhausted) {
        add('skipped (budget)', 'The call budget was used up while reading this part.');
        return undefined;
      }
      if (error.code === ErrorCode.NotFound || error.code === ErrorCode.UpstreamForbidden) {
        add('unavailable', `Mirakl answered ${error.code}: the API is not enabled or not allowed here.`);
        return undefined;
      }
    }
    throw error;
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
