// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { visible } from '../src/index.ts';

describe('approval values on the panel', () => {
  it('writes out what a person could not see, and leaves emoji and Persian text whole', () => {
    for (const code of [
      0xad, 0x34f, 0x115f, 0x180e, 0x206a, 0x2800, 0x3164, 0xfe0f, 0xffa0, 0xfff9, 0xe0041,
    ]) {
      const mark = `<U+${code.toString(16).toUpperCase().padStart(4, '0')}>`;
      expect(visible(`a${String.fromCodePoint(code)}b`, false)).toBe(`a${mark}b`);
    }
    for (const text of ['\u{1F468}\u200D\u{1F469}', '\u2764\uFE0F', '\u0645\u06CC\u200C\u062E'])
      expect(visible(text, false)).toBe(text);
    expect(visible('a\nb\u0007', true)).toBe('a\nb<U+0007>');
  });
});
