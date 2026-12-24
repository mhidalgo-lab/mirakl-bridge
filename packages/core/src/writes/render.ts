// SPDX-License-Identifier: Apache-2.0
// Approval text (ADR-0024, P7-03). An elicitation message is shown by the client as plain text, with no envelope, so a
// person reads our words and marketplace values side by side. Values are therefore always quoted, cleaned of
// control characters, their hidden characters written out as <U+XXXX>, flattened to one line, cut to a length, and look-alikes of the
// envelope tag are neutralised, so a value can neither pass as our text nor as an envelope. A verbatim value (a reply
// a person must read exactly) keeps its line breaks, each line indented under a marker line.
import { neutralise } from '../output/envelope.ts';
import { markHidden } from '../output/hidden.ts';
import { cleanText } from '../output/text.ts';
import type { PendingWrite, PreviewChange, PreviewValue, WriteAllowance } from './types.ts';

/** Longest quoted value in approval text. */
export const MAX_QUOTED_CHARS = 200;
/** Longest verbatim value (a reply) in approval text: longer replies are refused when planned. */
export const MAX_VERBATIM_CHARS = 5_000;

export const EXPERIMENTAL_LINE =
  'Experimental: this write is unverified on a real Mirakl instance. Check the result in the Mirakl back office.';

/** A value as approval text: quoted strings, plain numbers and booleans, `(none)` for null or absent. */
export function quoteValue(value: PreviewValue | undefined): string {
  if (value === undefined || value === null) return '(none)';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  const flat = neutralise(cleanText(markHidden(value)))
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(flat);
  const cut = chars.length > MAX_QUOTED_CHARS ? `${chars.slice(0, MAX_QUOTED_CHARS).join('')}…` : flat;
  return JSON.stringify(cut);
}

/** A verbatim value: every line kept (cleaned), indented with "| " so no line can start like our own text. */
export function verbatimBlock(value: PreviewValue | undefined): string {
  if (value === undefined || value === null) return '    | (empty)';
  const text = neutralise(cleanText(markHidden(String(value))));
  return text
    .split('\n')
    .map((line) => `    | ${line}`)
    .join('\n');
}

/** One preview line as text. */
export function renderChange(c: PreviewChange): string {
  if (c.verbatim === true) return `- ${c.label}:\n${verbatimBlock(c.after)}`;
  if (c.before === undefined) return `- ${c.label}: ${quoteValue(c.after)}`;
  if (c.after === undefined) return `- ${c.label}: ${quoteValue(c.before)}`;
  return `- ${c.label}: ${quoteValue(c.before)} -> ${quoteValue(c.after)}`;
}

function allowanceLine(a: WriteAllowance): string | undefined {
  const parts: string[] = [];
  if (a.grant !== undefined) parts.push(`${a.grant} for you`);
  if (a.deployment !== undefined) parts.push(`${a.deployment} for this server`);
  return parts.length === 0 ? undefined : `Writes left today after this one: ${parts.join(', ')}.`;
}

/**
 * The approval message: experimental warning, summary, the changes (values quoted, from the marketplace), notes, the
 * allowance and the expiry. Everything but the values is our text.
 */
export function approvalMessage(
  p: Pick<PendingWrite, 'summary' | 'changes' | 'notes' | 'expiresAt'>,
  allowance: WriteAllowance,
  now: number,
): string {
  const minutes = Math.max(1, Math.round((p.expiresAt - now) / 60_000));
  const lines = [
    EXPERIMENTAL_LINE,
    '',
    p.summary,
    '',
    'Changes (quoted values come from the marketplace):',
    ...p.changes.map(renderChange),
  ];
  if (p.notes.length > 0) lines.push('', ...p.notes.map((n) => `Note: ${n}`));
  const left = allowanceLine({
    ...(allowance.grant === undefined ? {} : { grant: Math.max(0, allowance.grant - 1) }),
    ...(allowance.deployment === undefined ? {} : { deployment: Math.max(0, allowance.deployment - 1) }),
  });
  lines.push(
    '',
    ...(left === undefined ? [] : [left]),
    `This approval expires in ${minutes} minute(s) and is used once.`,
  );
  return lines.join('\n');
}
