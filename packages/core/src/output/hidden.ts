// SPDX-License-Identifier: Apache-2.0
// Characters a person cannot see (THREAT_MODEL T79). They can carry an instruction into the conversation, or carry
// text past the person who approves a write. Hidden means: Unicode Default_Ignorable_Code_Point (tag characters,
// variation selectors, zero-width and filler letters, soft hyphen, bidirectional controls), the interlinear
// annotation marks U+FFF9 to U+FFFB and the blank braille pattern U+2800.
//
// A few are part of ordinary text and are allowed only where they do that work:
// - U+FE0E and U+FE0F straight after an emoji, and U+FE0F in a keycap (digit, U+FE0F, U+20E3);
// - U+200D between two emoji of one sequence;
// - the tag characters of the three flags of England, Scotland and Wales;
// - U+200C between two Arabic-script letters (Persian, Urdu);
// - U+200C and U+200D next to the virama of an Indic script (half forms, Sinhala conjuncts).
// Everything else is hidden, variation selectors of CJK ideographs and Mongolian included.

const FLAGS =
  '(\\u{1F3F4}\\u{E0067}\\u{E0062}(?:\\u{E0065}\\u{E006E}\\u{E0067}|\\u{E0073}\\u{E0063}\\u{E0074}|\\u{E0077}\\u{E006C}\\u{E0073})\\u{E007F})';
const HIDDEN = '\\p{Default_Ignorable_Code_Point}\\uFFF9-\\uFFFB\\u2800';
/** One of the three flags as a whole, or one hidden character: what is removed from text that is read. */
const HIDDEN_RE = new RegExp(`${FLAGS}|[${HIDDEN}]`, 'gu');
/**
 * The same, and what has no settled look: format characters, private use, unassigned code points, noncharacters and
 * lone surrogates. A person cannot tell what these are, so an approval writes them out and a write refuses them.
 */
const UNSHOWABLE_RE = new RegExp(`${FLAGS}|[${HIDDEN}\\p{Cf}\\p{Co}\\p{Cn}\\p{Cs}]`, 'gu');

const VIRAMA = '\\u094D\\u09CD\\u0A4D\\u0ACD\\u0B4D\\u0BCD\\u0C4D\\u0CCD\\u0D4D\\u0DCA';
const AFTER_EMOJI_RE = /\p{Extended_Pictographic}$/u;
const JOINS_FROM_RE = /\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]{0,2}$/u;
const JOINS_TO_RE = /^\p{Extended_Pictographic}/u;
const ARABIC_BEFORE_RE = /(?=\p{L})\p{Script=Arabic}\p{Mn}{0,4}$/u;
const ARABIC_AFTER_RE = /^(?=\p{L})\p{Script=Arabic}/u;
const AFTER_VIRAMA_RE = new RegExp(`\\p{L}\\p{M}{0,3}[${VIRAMA}]$`, 'u');
const BEFORE_VIRAMA_RE = new RegExp(`^[${VIRAMA}]`, 'u');
const INDIC_LETTER_RE = /(?=\p{L})[\u0900-\u0DFF]$/u;
/** Enough context for every rule above. */
const WINDOW = 16;

function allowed(text: string, at: number, char: string): boolean {
  const before = text.slice(Math.max(0, at - WINDOW), at);
  const after = text.slice(at + char.length, at + char.length + WINDOW);
  switch (char) {
    case '\uFE0E':
      return AFTER_EMOJI_RE.test(before);
    case '\uFE0F':
      return AFTER_EMOJI_RE.test(before) || (/[0-9#*]$/.test(before) && after.startsWith('\u20E3'));
    case '\u200C':
    case '\u200D':
      if (char === '\u200D' && JOINS_FROM_RE.test(before) && JOINS_TO_RE.test(after)) return true;
      if (char === '\u200C' && ARABIC_BEFORE_RE.test(before) && ARABIC_AFTER_RE.test(after)) return true;
      return AFTER_VIRAMA_RE.test(before) || (INDIC_LETTER_RE.test(before) && BEFORE_VIRAMA_RE.test(after));
    default:
      return false;
  }
}

const replaceHidden = (text: string, pattern: RegExp, replacement: (char: string) => string): string =>
  text.replace(pattern, (match: string, flag: string | undefined, at: number) =>
    flag !== undefined || allowed(text, at, match) ? match : replacement(match),
  );

/** `text` without its hidden characters. */
export const stripHidden = (text: string): string => replaceHidden(text, HIDDEN_RE, () => '');

/**
 * `text` with each character a person cannot see or tell apart written out as `<U+XXXX>`, for a person who has to
 * approve it. Which code points are unassigned follows the Unicode version of the runtime.
 */
export const markHidden = (text: string): string =>
  replaceHidden(
    text,
    UNSHOWABLE_RE,
    (c) => `<U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}>`,
  );
