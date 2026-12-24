// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { CORE_TOOLS, type ToolDefinition } from '../../packages/core/src/index.ts';
import { renderToolBody } from '../../scripts/tool-render.ts';
import { parseCommands } from '../src/cli.ts';
import { hashOf, withPolicy } from '../src/csp.ts';
import { brokenLinks, parsePage } from '../src/links.ts';
import { nameSearchButton } from '../src/theme-fixes.ts';
import { render } from './render.ts';

describe('text of a tool', () => {
  it('is shown, never parsed as HTML or as a directive', async () => {
    const hostile: ToolDefinition = {
      ...(CORE_TOOLS[0] as ToolDefinition),
      description:
        'a <img src=x onerror=alert(1)> </div> <script>x</script> {{ 7 * 7 }} {7 * 7} <untrusted-data> {.cls}' +
        '\n\n:::danger[x]\ny <b>z</b>\n:::\n\n<div onclick=alert(1)>\n\nimport x from "y" :abbr[t]{title=u} ::leaf',
    };
    const { code } = await render(renderToolBody(hostile).join('\n'));
    expect(code).not.toMatch(/<(img|script|untrusted-data|div|b|aside|abbr)\b/i);
    expect(code).not.toContain('</div>');
    for (const shown of [
      '&#x3C;untrusted-data>',
      '{.cls}',
      '{7 * 7}',
      ':::danger[x]',
      ':abbr[t]{title=u}',
      '::leaf',
    ])
      expect(code).toContain(shown);
  });
});

describe('policy of a page', () => {
  it('allows the inline scripts by hash and WebAssembly, and comes before them', () => {
    const html = '<head><meta charset="utf-8"/><script>a()</script><script src="/x.js"></script></head>';
    const known = { s: hashOf('a()') };
    const out = withPolicy(html, known);
    expect(out.indexOf('Content-Security-Policy')).toBeLessThan(out.indexOf('<script'));
    expect(out).toContain(`script-src 'self' 'wasm-unsafe-eval' ${hashOf('a()')};`);
    expect(out).not.toMatch(/script-src[^;]*'unsafe-(eval|inline)'/);
    expect(() => withPolicy('<head></head>', known)).toThrow('nowhere to put the policy');
  });
});

describe('search button', () => {
  const button =
    '<button data-open-modal disabled aria-label="Search"><span>Search</span><kbd><kbd>Ctrl</kbd><kbd>K</kbd></kbd></button>';

  it('is named as it reads, and a theme that writes it otherwise stops the build', () => {
    expect(nameSearchButton(`<p></p>${button}`)).toBe(
      '<p></p><button data-open-modal disabled aria-label="Search Ctrl K"><span>Search</span> <kbd><kbd>Ctrl</kbd> <kbd>K</kbd></kbd></button>',
    );
    expect(() => nameSearchButton('<button data-open-modal></button>')).toThrow('changed');
  });
});

describe('link check', () => {
  it('finds a missing page, a missing anchor and a missing file of the repository', () => {
    const a = parsePage(
      'a.html',
      '<h1 id="top">A</h1><a href="/mirakl-bridge/b.html#here">b</a><a href="./b.html#gone">x</a>' +
        '<a href="/mirakl-bridge/c.html">c</a><a href="/elsewhere">e</a>' +
        '<a href="https://github.com/mhidalgo-lab/mirakl-bridge/blob/main/nope.md">n</a>',
    );
    const b = parsePage('b.html', '<h2 id="here">B</h2>');
    expect(
      brokenLinks(
        [a, b],
        () => false,
        () => false,
      ).map((l) => l.replace(/^.*\((.*)\)$/, '$1')),
    ).toEqual(['no such anchor', 'no such page or file', 'outside the base path', 'not in the repository']);
  });
});

describe('command pages', () => {
  it('has one command per name in the help, with its lines', () => {
    const help = [
      'x',
      '',
      'Usage:',
      '  mirakl-bridge [stdio]        Serve',
      '  mirakl-bridge doctor         Check',
      '  mirakl-bridge doctor --server <url>',
      '                               A team server',
      '',
      'more',
    ].join('\n');
    expect(parseCommands(help)).toEqual([
      { name: 'stdio', usage: 'mirakl-bridge [stdio]\n      Serve' },
      {
        name: 'doctor',
        usage: 'mirakl-bridge doctor\n      Check\nmirakl-bridge doctor --server <url>\n      A team server',
      },
    ]);
    expect(() => parseCommands('nothing')).toThrow('Usage:');
  });
});
