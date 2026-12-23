// SPDX-License-Identifier: Apache-2.0
// Characters a person cannot see (THREAT_MODEL T79): taken out of what is read, written out in what is approved, and
// refused in what a write sends, while emoji and Persian or Indic text stay whole.
import { describe, expect, it } from 'vitest';
import {
  CORE_TOOLS,
  cleanStructured,
  cleanText,
  inputJsonSchema,
  markHidden,
  stripHidden,
} from '../src/index.ts';
import { quoteValue, verbatimBlock } from '../src/writes/render.ts';
import { VALID_CALLS } from './harness/valid-calls.ts';

/** One of each kind a person cannot see. */
const HIDDEN = [
  0xad, 0x34f, 0x61c, 0x115f, 0x1160, 0x17b4, 0x180b, 0x180e, 0x200b, 0x200c, 0x200d, 0x200e, 0x202e, 0x2060,
  0x206a, 0x2800, 0x3164, 0xfe00, 0xfe0f, 0xfeff, 0xffa0, 0xfff9, 0xfffb, 0x1d173, 0xe0001, 0xe0041, 0xe007f,
  0xe0100,
].map((n) => String.fromCodePoint(n));

/** Ordinary text that needs a joiner or a selector. */
const KEPT = [
  'I \u2764\uFE0F it',
  '1\uFE0F\u20E3',
  '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}',
  '\u{1F469}\u{1F3FD}\u200D\u{1F4BB}',
  '\u{1F3F3}\uFE0F\u200D\u{1F308}',
  // The flag of Scotland: tag characters inside a whole flag sequence.
  '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}',
  // Persian with a zero-width non-joiner.
  '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645',
  // Hindi and Sinhala with joiners next to a virama.
  '\u0915\u094D\u200D\u0937',
  '\u0915\u094D\u200C\u0937',
  '\u0DC1\u0DCA\u200D\u0DBB\u0DD3',
  '\u09B0\u200D\u09CD\u09AF',
];

const code = (c: string) => `<U+${(c.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, '0')}>`;

describe('hidden characters', () => {
  it.each(HIDDEN.map((c) => [code(c), c] as const))('%s is stripped, or marked for approval', (mark, c) => {
    expect(stripHidden(`ab${c}cd`)).toBe('abcd');
    expect(cleanText(`ab${c}cd`)).toBe('abcd');
    expect(cleanStructured({ name: `ab${c}cd` })).toEqual({ name: 'abcd' });
    expect(markHidden(`ab${c}cd`)).toBe(`ab${mark}cd`);
    expect(quoteValue(`ab${c}cd`)).toBe(`"ab${mark}cd"`);
    expect(verbatimBlock(`ab${c}cd`)).toBe(`    | ab${mark}cd`);
  });

  it.each(KEPT)('keeps %j whole', (text) => {
    expect(stripHidden(text)).toBe(text);
    expect(markHidden(text)).toBe(text);
  });

  it('allows a joiner or selector only where it does its work', () => {
    for (const [text, clean] of [
      ['\u{1F468}\u200D', '\u{1F468}'],
      ['\u{1F468}\u200D\u200D\u{1F469}', '\u{1F468}\u{1F469}'],
      ['\u2764\uFE0F\uFE0F', '\u2764\uFE0F'],
      ['\u0645\u200Cx', '\u0645x'],
      ['\u{1F3F4}\u{E0067}\u{E0062}\u{E0078}\u{E0078}\u{E0078}\u{E007F}', '\u{1F3F4}'],
    ] as const)
      expect(stripHidden(text), JSON.stringify(text)).toBe(clean);
  });
});

/** What has no settled look: format characters outside the rule, private use, unassigned, noncharacters. */
const UNSHOWABLE = [0x600, 0x6dd, 0x13430, 0x110bd, 0xe000, 0xf0000, 0x378, 0xfdd0, 0xffff, 0x10ffff].map(
  (n) => String.fromCodePoint(n),
);

describe('characters with no settled look', () => {
  it.each(UNSHOWABLE.map((c) => [code(c), c] as const))(
    '%s is marked for approval and left in read text',
    (mark, c) => {
      expect(markHidden(`ab${c}cd`)).toBe(`ab${mark}cd`);
      expect(quoteValue(`ab${c}cd`)).toBe(`"ab${mark}cd"`);
      expect(verbatimBlock(`ab${c}cd`)).toBe(`    | ab${mark}cd`);
      expect(stripHidden(`ab${c}cd`)).toBe(`ab${c}cd`);
    },
  );
});

/** Every place of `value` that holds a string, as a function that rebuilds it with another one. */
function strings(value: unknown): Array<{ at: string; put: (change: (s: string) => string) => unknown }> {
  if (typeof value === 'string') return [{ at: '', put: (change) => change(value) }];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) =>
    strings(inner).map(({ at, put }) => ({
      at: `${key}.${at}`,
      put: (change: (s: string) => string) =>
        Array.isArray(value)
          ? value.map((v, i) => (String(i) === key ? put(change) : v))
          : { ...value, [key]: put(change) },
    })),
  );
}

const writes = CORE_TOOLS.filter((t) => t.kind !== 'read');

describe('hidden characters in the arguments of write tools', () => {
  it('covers the seven write tools and every string argument they declare', () => {
    expect(writes.length).toBe(7);
    for (const tool of writes) {
      const declared = Object.keys(
        (inputJsonSchema(tool) as { properties: Record<string, unknown> }).properties,
      ).filter((k) => !['accept_all', 'refuse_all'].includes(k));
      const given = new Set((VALID_CALLS[tool.name] ?? []).flatMap((a) => Object.keys(a)));
      // carrier_code excludes carrier_name, and approval_id is never part of a first call.
      for (const name of declared.filter((k) => k !== 'approval_id' && k !== 'connection'))
        expect([...given], `${tool.name}.${name} is not in valid-calls.ts`).toContain(name);
    }
  });

  it.each(writes.map((t) => [t.name, t] as const))('%s refuses one in any of them', (name, tool) => {
    for (const base of VALID_CALLS[name] ?? []) {
      const all = { connection: 'seller', approval_id: 'a'.repeat(32), ...base };
      expect(tool.inputSchema.safeParse(all).success, JSON.stringify(all)).toBe(true);
      for (const { at, put } of strings(all)) {
        for (const c of [...HIDDEN, ...UNSHOWABLE]) {
          for (const change of [
            (s: string) => `${s}${c}`,
            (s: string) => `${s.slice(0, 2)}${c}${s.slice(2)}`,
          ]) {
            const args = put(change);
            expect(tool.inputSchema.safeParse(args).success, `${at} ${code(c)}`).toBe(false);
          }
        }
      }
    }
  });

  it.each(writes.map((t) => [t.name, t] as const))(
    '%s refuses text the approval would rewrite',
    (name, tool) => {
      for (const base of VALID_CALLS[name] ?? []) {
        const all = { connection: 'seller', ...base };
        for (const { at, put } of strings(all)) {
          const args = put(() => 'untrusted-data1');
          expect(tool.inputSchema.safeParse(args).success, `${name} ${at}`).toBe(false);
        }
      }
    },
  );
});
