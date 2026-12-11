// SPDX-License-Identifier: Apache-2.0
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { bindingHash, decodeCursor, encodeCursor, MbError } from '../src/index.ts';

describe('cursor', () => {
  it('round-trips and is bound to the question', () => {
    const b = bindingHash({ tool: 't', states: ['SHIPPING'] });
    const c = encodeCursor(40, 20, b);
    expect(decodeCursor(c, b)).toEqual({ page: 40, size: 20 });
    expect(() => decodeCursor(c, bindingHash({ tool: 't', states: ['SHIPPED'] }))).toThrow(MbError);
    const t = encodeCursor('t20', 20, b);
    expect(decodeCursor(t, b)).toEqual({ page: 't20', size: 20 });
  });

  it('binding is independent of key order', () => {
    expect(bindingHash({ a: 1, b: 2 })).toBe(bindingHash({ b: 2, a: 1 }));
  });

  it('refuses arbitrary strings without throwing anything but MbError', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (s) => {
        try {
          decodeCursor(s, 'x');
        } catch (e) {
          return e instanceof MbError;
        }
        return false;
      }),
      { seed: 20261209, numRuns: 300 },
    );
  });
});
