// SPDX-License-Identifier: Apache-2.0

import { createMarkdownRenderer } from 'vitepress';
import { describe, expect, it } from 'vitest';
import { CORE_TOOLS, type ToolDefinition } from '../../packages/core/src/index.ts';
import { renderToolBody } from '../../scripts/tool-render.ts';
import { parseCommands } from '../src/cli.ts';
import { inlineScriptHashes, withPolicy } from '../src/csp.ts';
import { brokenLinks, parsePage } from '../src/links.ts';
import { MARKDOWN } from '../src/render.ts';

describe('text of a tool', () => {
  it('is shown, never parsed as HTML or as a template', async () => {
    const hostile: ToolDefinition = {
      ...(CORE_TOOLS[0] as ToolDefinition),
      description:
        'a <img src=x onerror=alert(1)> </div> <script>x</script> {{ 7 * 7 }} <untrusted-data> {.cls}',
    };
    const md = await createMarkdownRenderer(process.cwd(), MARKDOWN, '/');
    const html = await md.renderAsync(renderToolBody(hostile).join('\n'), {});
    expect(html).not.toMatch(/<(img|script|untrusted-data)\b/);
    expect(html).toContain('&lt;untrusted-data&gt; {.cls}');
    expect(html.match(/<\/div>/g)).toHaveLength(1);
    expect(html.startsWith('<div v-pre>')).toBe(true);
    expect(html.trimEnd().endsWith('</div>')).toBe(true);
  });
});

describe('policy of a page', () => {
  it('allows the inline scripts by hash and comes before them', () => {
    const html = '<head><meta charset="utf-8"><script>a()</script><script src="/x.js"></script></head>';
    expect(inlineScriptHashes(html)).toHaveLength(1);
    const out = withPolicy(html);
    expect(out.indexOf('Content-Security-Policy')).toBeLessThan(out.indexOf('<script'));
    expect(out).toContain(`script-src 'self' ${inlineScriptHashes(html)[0]};`);
    expect(out).not.toMatch(/script-src[^;]*unsafe/);
    expect(() => withPolicy('<head></head>')).toThrow('nowhere to put the policy');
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
