// SPDX-License-Identifier: Apache-2.0
// The quota options of `admin workspace` and `admin grant` (ADR-0028), and the rows of `admin workspace usage`.
import { type FlagSpec, type Parsed, UsageError } from './args.ts';

const FLAGS = {
  'calls-per-day': 'callsPerDay',
  'calls-per-month': 'callsPerMonth',
  'upstream-per-day': 'upstreamPerDay',
  'upstream-per-month': 'upstreamPerMonth',
} as const;

export const QUOTA_SPEC: FlagSpec = Object.fromEntries(Object.keys(FLAGS).map((f) => [f, 'string' as const]));

export const quotaUsageText = (values: string): string =>
  Object.keys(FLAGS)
    .map((f) => `[--${f} ${values}]`)
    .join(' ');

/** The words a command accepts besides a number, and what each sends. `none` and `inherit` remove the field. */
export type QuotaWords = Readonly<Record<string, 'unlimited' | null>>;
export const WORKSPACE_ADD_WORDS: QuotaWords = {};
export const WORKSPACE_WORDS: QuotaWords = { none: null };
export const GRANT_ADD_WORDS: QuotaWords = { unlimited: 'unlimited' };
export const GRANT_WORDS: QuotaWords = { unlimited: 'unlimited', inherit: null };

/** The `quotas` member of a request, or undefined when no quota option was given. */
export function quotaBody(p: Parsed, words: QuotaWords): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  for (const [flag, field] of Object.entries(FLAGS)) {
    const key = flag.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
    const value = p.flags[key] as string | undefined;
    if (value === undefined) continue;
    if (Object.hasOwn(words, value)) out[field] = words[value];
    else if (/^\d{1,10}$/.test(value) && Number(value) >= 1) out[field] = Number(value);
    else {
      const also = Object.keys(words);
      throw new UsageError(
        `--${flag} must be a whole number from 1${also.length === 0 ? '' : `, or ${also.join(' or ')}`}.`,
      );
    }
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

interface UsageItem {
  readonly grantId: string;
  readonly email?: string;
  readonly quotas: Record<string, number>;
  readonly usage?: Record<string, number>;
}

export const USAGE_COLUMNS: readonly string[] = [
  'grantId',
  'email',
  'callsToday',
  'callsMonth',
  'upstreamToday',
  'upstreamMonth',
];

/** One row per grant: `used/quota`, `used` alone where that count has no quota, `-` where nothing is counted. */
export function usageRows(items: readonly unknown[]): Record<string, unknown>[] {
  return (items as UsageItem[]).map((i) => {
    const of = (used: string, limit: string) =>
      i.usage === undefined
        ? undefined
        : `${i.usage[used]}${i.quotas[limit] === undefined ? '' : `/${i.quotas[limit]}`}`;
    return {
      grantId: i.grantId,
      email: i.email,
      callsToday: of('callsDay', 'callsPerDay'),
      callsMonth: of('callsMonth', 'callsPerMonth'),
      upstreamToday: of('upstreamDay', 'upstreamPerDay'),
      upstreamMonth: of('upstreamMonth', 'upstreamPerMonth'),
    };
  });
}
