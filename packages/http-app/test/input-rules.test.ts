// SPDX-License-Identifier: Apache-2.0
// docs/reference/input-rules.md against the tools: a new tool with combined arguments has to be listed there.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CORE_TOOLS } from '@mirakl-bridge/core';
import { describe, expect, it } from 'vitest';

const page = readFileSync(
  fileURLToPath(new URL('../../../docs/reference/input-rules.md', import.meta.url)),
  'utf8',
);
const rows = (heading: string): string[] =>
  (page.split(`### ${heading}\n`)[1]?.split('\n###')[0] ?? '').split('\n').filter((l) => l.startsWith('|'));
const tools = (names: (keys: string[]) => boolean): string[] =>
  CORE_TOOLS.filter((t) => names(Object.keys(t.inputSchema.shape))).map((t) => t.name);

describe('the list of combined-input rules', () => {
  it('names every tool that takes a date bound', () => {
    const listed = rows('Date ranges');
    for (const tool of CORE_TOOLS) {
      const dates = Object.keys(tool.inputSchema.shape).filter((k) =>
        /^(created|updated)_(from|to)$/.test(k),
      );
      // Only a filter on one start date, with no rule of its own, needs no row.
      if (!dates.some((k) => k.endsWith('_to'))) continue;
      const row = listed.find((l) => l.startsWith(`| \`${tool.name}\` |`));
      expect(row, tool.name).toBeDefined();
      for (const name of dates) expect(row, `${tool.name} ${name}`).toContain(`\`${name}\``);
    }
  });

  it('names every tool that takes a shop by name or by id', () => {
    const listed = rows('Fields that exclude or require each other').join('\n');
    const both = tools((k) => k.includes('shop_name') && (k.includes('shop_id') || k.includes('shop_ids')));
    expect(both.length).toBeGreaterThan(0);
    for (const name of both) expect(listed, name).toContain(`\`${name}\``);
  });

  it('lists the operator-only arguments as the tools refuse them', () => {
    const listed = rows('Operator-only arguments');
    const root = new URL('../../core/src/tools/', import.meta.url);
    let seen = 0;
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.ts')) continue;
      const source = readFileSync(new URL(file, root), 'utf8');
      const names = [...source.matchAll(/^ {2}name: '([a-z_]+)'/gm)].map((m) => m[1] as string);
      // resolve-shop.ts declares no tool: its mention of the call is a comment.
      if (names.length === 0) continue;
      for (const call of source.matchAll(/operatorOnly\(conn, args[^[]*\[([^\]]*)\]/g)) {
        const refused = [...(call[1] as string).matchAll(/'([a-z_]+)'/g)].map((m) => m[1] as string);
        for (const tool of names) {
          const row = listed.find((l) => l.includes(`\`${tool}\``));
          if (row === undefined) continue;
          seen++;
          for (const argument of refused) expect(row, `${tool} ${argument}`).toContain(`\`${argument}\``);
        }
        expect(
          names.some((tool) => listed.some((l) => l.includes(`\`${tool}\``))),
          file,
        ).toBe(true);
      }
    }
    expect(seen).toBeGreaterThan(5);
  });
});
