// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isCurrent } from '../gen-admin-assets.ts';

const SRC = new URL('../../packages/admin-ui/src/', import.meta.url).pathname;
const OUT = join(SRC, 'assets.generated.ts');

describe('admin UI repository checks', () => {
  it('the generated assets module is current (run `pnpm ui:assets`)', () => {
    expect(isCurrent(readFileSync(OUT, 'utf8'))).toBe(true);
  });

  it('a changed asset makes the generated module stale', () => {
    const current = readFileSync(OUT, 'utf8');
    expect(isCurrent(`${current}\n`)).toBe(false);
  });

  it('no component builds HTML from strings or uses inline styles and handlers', () => {
    for (const file of readdirSync(SRC).filter((f) => /\.tsx?$/.test(f) && f !== 'assets.generated.ts')) {
      const text = readFileSync(join(SRC, file), 'utf8')
        .split('\n')
        .filter((l) => !l.trimStart().startsWith('//'))
        .join('\n');
      expect(text, file).not.toMatch(/\braw\s*\(|dangerouslySetInnerHTML|\bhtml`|hono\/html/);
      expect(text, file).not.toMatch(/\sstyle=|\son[a-z]+=\{/);
    }
  });
});
