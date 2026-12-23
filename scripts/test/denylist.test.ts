// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { findHits } from '../check-denylist.ts';

describe('check-denylist', () => {
  it('finds a term in a file or a file name, without repeating it', () => {
    const hits = findHits(
      [
        { path: 'docs/a.md', text: 'one\nsee Acme-Private here' },
        { path: 'docs/acme-private.md', text: 'clean' },
        { path: 'docs/b.md', text: 'clean' },
      ],
      ['acme-private'],
    );
    expect(hits).toEqual([
      'docs/a.md:2: matches denylist term #1',
      'docs/acme-private.md: file name matches denylist term #1',
    ]);
  });
});
