// SPDX-License-Identifier: Apache-2.0
// Shared settings of the property tests (docs/dev/testing.md, "Fuzzing"): a small fixed number of runs by default,
// more with FUZZ_SCALE, and FUZZ_SEED to replay a failure. fast-check prints the seed and path of every failure.
import fc from 'fast-check';

// Read through globalThis: the core packages are typed without Node.
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

const positive = (text: string | undefined): number | undefined => {
  const n = Number(text);
  return text !== undefined && Number.isFinite(n) && n > 0 ? n : undefined;
};

const SCALE = positive(env['FUZZ_SCALE']) ?? 1;
const SEED = Number(env['FUZZ_SEED'] ?? Number.NaN);

/** The fast-check parameters of one property: `runs` runs, times FUZZ_SCALE. */
export function fuzz(runs: number): { numRuns: number; seed?: number } {
  return {
    numRuns: Math.max(1, Math.round(runs * SCALE)),
    ...(Number.isInteger(SEED) ? { seed: SEED } : {}),
  };
}

/** A test timeout that grows with FUZZ_SCALE. */
export const fuzzTimeout: number = 60_000 * Math.max(1, SCALE);

/** Pieces that have broken parsers before: separators, traversal, control and invisible characters, lookalikes. */
export const NASTY: readonly string[] = [
  '',
  ' ',
  '.',
  '..',
  '../',
  '..%2f',
  '%2e%2e',
  '%00',
  '/',
  '//',
  '\\',
  '?',
  '#',
  '&',
  '=',
  ';',
  ':',
  '@',
  ',',
  '%',
  '+',
  '\r\n',
  '\n',
  '\t',
  '\0',
  '\u007f',
  '\u00ad',
  '\u0301',
  '\u2800',
  '\u3164',
  '\u{e0041}',
  '\ufe0f',
  '\u200b',
  '\u202e',
  '\u2028',
  '\ufeff',
  '\ud800',
  'é',
  '／',
  '．．',
  '<',
  '>',
  '"',
  "'",
  '{',
  '}',
  '[',
  ']',
  'http://',
  'https://evil.example',
  '__proto__',
  'constructor',
];

/** Text made of ordinary characters, any code point and the nasty pieces, mixed. */
export const hostileText = (maxUnits = 12): fc.Arbitrary<string> =>
  fc.oneof(
    fc.string({
      unit: fc.oneof(fc.constantFrom(...NASTY), fc.string({ unit: 'binary', maxLength: 3 })),
      maxLength: maxUnits,
    }),
    fc.string({ maxLength: 40 }),
    fc.constantFrom(...NASTY),
  );
