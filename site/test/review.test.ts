// SPDX-License-Identifier: Apache-2.0
// One test per finding of the reviews of the site: each fails without its fix.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarkdownRenderer } from 'vitepress';
import { afterAll, describe, expect, it } from 'vitest';
import { sidebarHtml } from '../src/content.ts';
import { hashOf, inlineScriptHashes, KNOWN_SCRIPTS } from '../src/csp.ts';
import { brokenLinks, parsePage } from '../src/links.ts';
import { refuseFrontMatter, stripComments, titleOf } from '../src/markdown.ts';
import { release, toolState } from '../src/release.ts';
import { MARKDOWN } from '../src/render.ts';

const dir = mkdtempSync(join(tmpdir(), 'mb-site-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the tag matching of the checks', () => {
  it('sees upper-case tags and unusual end tags', () => {
    const page = parsePage(
      'a.html',
      '<SCRIPT>const s = "<img src=no.png>"</SCRIPT x><IMG SRC="https://other.example/x.png"><A HREF="/dead">x</A>',
    );
    expect(page.resources).toEqual(['https://other.example/x.png']);
    expect(page.links).toEqual(['https://other.example/x.png', '/dead']);
  });
});

describe('titles', () => {
  it('reach the sidebar as text, shown in full', () => {
    const text = titleOf('# Using `<url>` & "quotes"', 'x');
    const [group] = sidebarHtml([{ text: 'Guides', collapsed: false, items: [{ text, link: '/a' }] }]);
    expect(group?.items[0]?.text).toBe('Using &lt;url&gt; &amp; &quot;quotes&quot;');
  });

  it('cannot bring a script: only the two known inline scripts are accepted', () => {
    const known = { 'check-mac-os': hashOf('mac()') };
    expect(inlineScriptHashes('<script id="check-mac-os">mac()</script>', known)).toEqual([hashOf('mac()')]);
    for (const html of [
      '<li><script>steal()</script></li>',
      '<SCRIPT>steal()</SCRIPT>',
      '<script>steal()</script\t\n bar>',
      '<script id="check-mac-os">steal()</script>',
      '<SCRIPT data-src="x">steal()</SCRIPT >',
    ])
      expect(() => inlineScriptHashes(html, known)).toThrow('not VitePress');
    expect(Object.keys(KNOWN_SCRIPTS)).toEqual(['check-dark-mode', 'check-mac-os']);
  });
});

describe('resources from elsewhere', () => {
  it('fail on any page, while links to other sites do not', () => {
    const page = parsePage(
      'zz/unsampled.html',
      '<a href="https://a.test/">a</a><link rel="canonical" href="https://a.test/c"><img src="data:image/png;base64,">' +
        '<img src="https://b.test/i.png"><script src="//c.test/s.js"></script>' +
        '<link rel="preload stylesheet" href="https://d.test/s.css"><img srcset="https://e.test/i.png 2x">',
    );
    const found = brokenLinks(
      [page],
      () => true,
      () => true,
    );
    expect(found.map((f) => /(\w)\.test/.exec(f)?.[1])).toEqual(['b', 'c', 'd', 'e']);
  });
});

describe('front matter of a document', () => {
  it('is refused, also when a comment hid it', () => {
    const pages = [
      '---\nhead: []\n---\n# A',
      '\uFEFF---js\n{}\n---',
      stripComments('<!-- x -->---\nhead: []\n---'),
    ];
    for (const page of pages) expect(() => refuseFrontMatter('docs/a.md', page)).toThrow('front matter');
    expect(refuseFrontMatter('docs/a.md', '# A\n\n---\n')).toContain('# A');
  });
});

describe('include directives', () => {
  it('never read a file, in text, in a fence or reassembled by the comment stripping', async () => {
    writeFileSync(join(dir, 'secret.txt'), 'TOP-SECRET-VALUE\n');
    const markdown = stripComments(
      [
        '<!-<!-- -->-@include: ./secret.txt-->',
        '',
        '```md',
        '<!--@include: ./secret.txt-->',
        '```',
        '',
        '<<< ./secret.txt',
        '',
        '```md',
        '<<< ./secret.txt',
        '```',
      ].join('\n'),
    );
    const md = await createMarkdownRenderer(dir, MARKDOWN, '/');
    const html = await md.renderAsync(markdown, { path: join(dir, 'a.md'), relativePath: 'a.md' });
    expect(html).not.toContain('TOP-SECRET-VALUE');
    expect(html).toContain('@include');
  });
});

describe('comments and code spans', () => {
  it('keeps what code shows and the text after a lone opener', () => {
    for (const text of [
      'write `<!--` to open, then text',
      'a `<!-- b -->` c',
      'two ``<!-- ` --> `` ticks',
      'a span `over\n<!-- two --> lines`',
      'mid <!-- never closed, and more\n\nafter',
    ])
      expect(stripComments(text)).toBe(text);
    expect(stripComments('a `x` <!-- gone --> b')).toBe('a `x`  b');
    expect(stripComments('<!-- open\nto the end')).toBe('\n');
  });
});

describe('newer than the release', () => {
  const row = '| [`a`](#a) | core |';
  const released = ['| Tool |', row, '', '## a', '', '**A.** Does.', '', '## b', ''].join('\n');

  it('marks a tool that is new or whose row or section changed', () => {
    expect(toolState(released, 'a', row, ['**A.** Does.', ''])).toBeUndefined();
    expect(toolState(released, 'a', row, ['**A.** Does.', '', '| `x` | string |', ''])).toBe('changed');
    expect(toolState(released, 'a', '| [`a`](#a) | other |', ['**A.** Does.'])).toBe('changed');
    expect(toolState(released, 'c', row, [])).toBe('new');
  });

  it('knows when the code of the command line changed', () => {
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir });
    const put = (path: string, text: string) => {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    git('init', '-q');
    put('apps/cli/src/main.ts', 'a');
    put('docs/a.md', 'a');
    git('add', 'apps', 'docs');
    git('commit', '-qm', 'release', '--no-gpg-sign');
    git('tag', 'v1.0.0');
    put('docs/a.md', 'b');
    expect(release(dir, '1.0.0').commandLineChanged).toBe(false);
    put('apps/cli/src/main.ts', 'b');
    expect(release(dir, '1.0.0').commandLineChanged).toBe(true);
  });
});

describe('anchors of links to files of the repository', () => {
  it('are checked against the headings and lines of the file', () => {
    const at = 'https://github.com/mhidalgo-lab/mirakl-bridge/blob/main/';
    const page = parsePage(
      'a.html',
      ['x.md#a-b', 'x.md#a-b-1', 'x.md#gone', 'y.ts#L2', 'y.ts#L9']
        .map((l) => `<a href="${at}${l}">l</a>`)
        .join(''),
    );
    const read = (file: string) => (file === 'x.md' ? '## A `b`\n\n## A b\n' : 'one\ntwo\n');
    const found = brokenLinks(
      [page],
      () => true,
      () => true,
      read,
    );
    expect(found.map((f) => f.replace(/.*main\/(\S+) .*/, '$1'))).toEqual(['x.md#gone', 'y.ts#L9']);
  });
});

describe('the workflow', () => {
  it('uploads what it built before anything restored from a cache runs, and deploys only after the job', () => {
    const workflow = readFileSync(new URL('../../.github/workflows/site.yml', import.meta.url), 'utf8');
    const at = (text: string) => workflow.indexOf(text);
    expect(at('upload-pages-artifact@')).toBeGreaterThan(at('pnpm site:build'));
    expect(at('upload-pages-artifact@')).toBeLessThan(at('actions/cache@'));
    expect(workflow).toMatch(/deploy:\n(.*\n)*? {4}needs: build\n/);
  });
});
