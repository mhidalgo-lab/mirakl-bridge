// SPDX-License-Identifier: Apache-2.0
// The one place tool results are put together (ADR-0008). A result is:
//   1. a one-line summary written by us (never upstream text),
//   2. `Note:` lines written by us,
//   3. data blocks, each inside its own untrusted-data envelope,
// plus `structuredContent` (always alongside the text) and `_meta["mirakl-bridge/result"]`.
// Tools never format output themselves; they call `shapeResult`.
import type { ToolContext } from '../context.ts';
import type { ToolOutput } from '../tool.ts';
import { envelope, neutralise, newEnvelopeId } from './envelope.ts';
import { formatRows, type OutputFormat, type Row, resolveCaps } from './format.ts';
import { cleanText } from './text.ts';

export const RESULT_META_KEY = 'mirakl-bridge/result';

export interface RowsBlock {
  /** Our own label, e.g. "products" or "facets". */
  readonly source: string;
  readonly rows: readonly Row[];
  readonly columns: readonly string[];
  /** Overrides the call's format for this block (facets read better as a table). */
  readonly format?: OutputFormat;
}

export interface TextBlock {
  readonly source: string;
  /** Upstream text, shown inside the envelope. */
  readonly text: string;
}

export type Block = RowsBlock | TextBlock;

export interface ResultSpec {
  /** One line, our words. */
  readonly summary: string;
  /** Our words. */
  readonly notes?: readonly string[];
  readonly blocks?: readonly Block[];
  readonly format?: OutputFormat;
  /** `structuredContent`: rows under `items`, plus any other fields. Always present when the tool has rows. */
  readonly structured?: Readonly<Record<string, unknown>>;
  /** Extra fields for `_meta["mirakl-bridge/result"]`. */
  readonly meta?: Readonly<Record<string, unknown>>;
}

/**
 * Cleans every string inside `structuredContent` (ADR-0008, amendment P6-20): the same cleaning the enveloped text gets
 * (control, bidi and zero-width characters out) plus look-alikes of the envelope marker neutralised. Keys, numbers,
 * booleans and null pass unchanged. One pass, linear in the size of the value.
 */
export function cleanStructured<T>(value: T): T {
  return clean(value) as T;
}

function clean(v: unknown): unknown {
  if (typeof v === 'string') return neutralise(cleanText(v));
  if (Array.isArray(v)) return v.map(clean);
  if (v !== null && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = clean(x);
    return out;
  }
  return v;
}

/** What this call took from the cache (ADR-0025): how many answers and the age of the oldest. */
function cacheReport(ctx: ToolContext): { hits: number; ageSeconds: number } | undefined {
  const use = ctx.cacheUse;
  if (use?.oldestStoredAt === undefined) return undefined;
  const ageSeconds = Math.max(0, Math.round((ctx.clock.now() - use.oldestStoredAt) / 1000));
  return { hits: use.hits, ageSeconds };
}

const isRows = (b: Block): b is RowsBlock => 'rows' in b;

export function shapeResult(ctx: ToolContext, spec: ResultSpec): ToolOutput<Record<string, unknown>> {
  const id = newEnvelopeId(ctx.random);
  const caps = resolveCaps({ maxRows: ctx.limits.maxOutputRows });
  const notes = [...(spec.notes ?? [])];
  const cache = cacheReport(ctx);
  if (cache !== undefined)
    notes.push(
      `Part of this answer comes from the cache: the oldest data was read from Mirakl ${cache.ageSeconds} s ago.`,
    );
  const parts: string[] = [];
  let truncated = false;
  for (const block of spec.blocks ?? []) {
    if (isRows(block)) {
      if (block.rows.length === 0) continue;
      const f = formatRows(block.rows, block.columns, block.format ?? spec.format ?? 'auto', caps);
      if (f.rowsCut > 0) {
        truncated = true;
        notes.push(
          `Truncated: ${f.rowsShown} of ${block.rows.length} ${block.source} rows shown. To see the rest, ask for fewer rows per page (limit) and follow nextCursor, or narrow the search.`,
        );
      }
      if (f.valuesCut > 0) notes.push(`${f.valuesCut} long value(s) in ${block.source} were shortened (…).`);
      parts.push(envelope(f.text, id, block.source));
    } else if (block.text.trim() !== '') {
      const text = cleanText(block.text);
      const max = caps.maxBlockChars;
      if (text.length > max) {
        truncated = true;
        notes.push(`Truncated: ${block.source} cut at ${max} characters.`);
      }
      parts.push(envelope(text.length > max ? `${text.slice(0, max)}…` : text, id, block.source));
    }
  }
  const text = [spec.summary, ...notes.map((n) => `Note: ${n}`), ...parts].join('\n');
  const structured =
    spec.structured === undefined
      ? undefined
      : { ...cleanStructured(spec.structured), ...(notes.length ? { notes } : {}) };
  return {
    text,
    ...(structured === undefined ? {} : { structured }),
    meta: {
      [RESULT_META_KEY]: {
        requestId: ctx.requestId,
        upstreamRequests: ctx.budget.used,
        truncated,
        // String values in `structuredContent` come from the marketplace: cleaned, not enveloped (ADR-0008).
        ...(structured === undefined ? {} : { structuredUntrusted: true }),
        ...(spec.meta ?? {}),
        ...(cache === undefined ? {} : { cache }),
      },
    },
  };
}
