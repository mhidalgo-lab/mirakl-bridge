// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { trimTrailingSlashes } from '../src/mirakl/endpoints.ts';

describe('trimTrailingSlashes', () => {
  it.each([
    ['https://harbor.example.com/', 'https://harbor.example.com'],
    ['https://harbor.example.com///', 'https://harbor.example.com'],
    ['https://harbor.example.com/api', 'https://harbor.example.com/api'],
    ['/', ''],
    ['', ''],
  ])('%j → %j', (input, want) => {
    expect(trimTrailingSlashes(input)).toBe(want);
  });

  it('runs in linear time on a long run of slashes', () => {
    const input = `a${'/'.repeat(200_000)}b${'/'.repeat(200_000)}`;
    const started = performance.now();
    expect(trimTrailingSlashes(input)).toBe(`a${'/'.repeat(200_000)}b`);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
