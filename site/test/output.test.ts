// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { ExpressiveCode } from 'astro-expressive-code';
import { describe, expect, it } from 'vitest';
import { CORE_TOOLS, type ToolDefinition } from '../../packages/core/src/index.ts';
import { renderToolBody } from '../../scripts/tool-render.ts';
import { parseCommands } from '../src/cli.ts';
import { hashOf, inlineScriptHashes, withPolicy } from '../src/csp.ts';
import { brokenLinks, parsePage } from '../src/links.ts';
import { CODE_BLOCKS, remarkAsWritten } from '../src/render.ts';
import { nameSearchButton } from '../src/theme-fixes.ts';
import { render, renderWithoutOurs } from './render.ts';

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

describe('directives, with the transforms of the theme', () => {
  it('stay text, though the theme alone would draw them', async () => {
    const markdown = ':::note\nhello\n:::';
    expect((await renderWithoutOurs(markdown)).code).toContain('<aside');
    const { code } = await render(markdown);
    expect(code).not.toContain('<aside');
    expect(code).toContain(':::note');
  });
});

describe('links with a scheme that runs or smuggles', () => {
  const urls = [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,hi',
    'vbscript:x',
    'file:///etc/passwd',
    'javascript&colon;alert(1)',
    '&#106;avascript:alert(1)',
    'java&#9;script:alert(1)',
    'java&#x0A;script:alert(1)',
    '&#1;javascript:alert(1)',
  ];

  it('are shown as text, inline, as a reference, as an autolink and as an image', async () => {
    const markdown = [
      ...urls.map((u) => `[inline](${u}) ![image](${u})`),
      '[angle](<java\tscript:alert(1)>)',
      '[full][r] ![picture][r] [r] <javascript:alert(2)> <data:text/html,x>',
      '',
      '[r]: javascript:alert(3)',
    ].join('\n\n');
    const { code } = await render(markdown);
    expect(code).not.toMatch(/<(a|img)\b/);
    for (const shown of ['[inline](javascript:alert(1))', '[full][r]', '[r]: javascript:alert(3)'])
      expect(code).toContain(shown);
  });

  it('while web, mail and relative ones stay links', async () => {
    const { code } = await render(
      ['http://a.test', 'https://a.test', 'mailto:a@a.test', '/b', './c.png', '#d', 'e?f=g:h']
        .map((u) => `[l](${u})`)
        .join(' '),
    );
    expect(code.match(/<a href=/g)).toHaveLength(7);
  });
});

describe('a leaf of the tree', () => {
  it('gets no key for children, which MDX would fail on', () => {
    const tree = { type: 'root', children: [{ type: 'mdxjsEsm', value: 'import a from "b"' }] };
    remarkAsWritten()(tree, { value: '', data: {} });
    expect(Object.keys(tree.children[0] as object)).toEqual(['type', 'value']);
  });
});

describe('a table of arguments', () => {
  it('is marked, keeps its roles and says "required" for a phone; other tables are only focusable', async () => {
    const { code } = await render(
      '| Argument | Type | Required | Description |\n|-|-|-|-|\n| a | string | yes | A |\n| b | string |  | B |',
    );
    expect(code).toContain('<table tabindex="0" class="mb-args" role="table">');
    expect(code.match(/role="row"/g)).toHaveLength(3);
    expect(code.match(/role="cell"/g)).toHaveLength(8);
    expect(code.match(/<span class="mb-narrow">required<\/span>/g)).toHaveLength(1);
    expect((await render('| Fact | Value |\n|-|-|\n| a | b |')).code).not.toMatch(/mb-args|role=/);
  });
});

describe('a diff block', () => {
  it('keeps its + and -', async () => {
    const text = async (options: ConstructorParameters<typeof ExpressiveCode>[0]) => {
      const { renderedGroupAst } = await new ExpressiveCode(options).render({
        code: '-const a = 1;\n+const a = 2;',
        language: 'diff',
      });
      const read = (node: { value?: string; tagName?: string; children?: unknown[] }): string =>
        node.tagName === 'button'
          ? ''
          : (node.value ?? (node.children ?? []).map((c) => read(c as typeof node)).join(''));
      return read(renderedGroupAst as Parameters<typeof read>[0]);
    };
    expect(await text(CODE_BLOCKS)).toMatch(/-const a = 1;[\s\S]*\+const a = 2;/);
    // The control: left to itself the theme cuts them off.
    expect(await text({})).not.toContain('+const');
  });
});

describe('the landing page', () => {
  it('keeps the anchors it had', () => {
    const page = readFileSync(new URL('../astro/pages/index.astro', import.meta.url), 'utf8');
    for (const id of ['quick-start', 'where-to-go']) expect(page).toContain(`id="${id}"`);
  });
});

describe('a script quoted in a code block', () => {
  const page =
    '<meta charset="utf-8"><button data-code="<script>hello()</script>">copy</button>' +
    '<pre>&lt;script&gt;</pre><a href="/mirakl-bridge/after.html">a</a>';

  it('is text to the policy and hides no later link from the check', () => {
    expect(inlineScriptHashes(page, {})).toEqual([]);
    expect(parsePage('a.html', page).links).toEqual(['/mirakl-bridge/after.html']);
    expect(() => inlineScriptHashes(`${page}<script>hello()</script>`, {})).toThrow("not the theme's");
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
