// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { githubSlug, type LinkContext, mapLinks, siteLink, stripComments } from '../src/markdown.ts';
import { selectDocs } from '../src/nav.ts';

const files = new Set([
  'docs/guide/a.md',
  'docs/guide/b.md',
  'docs/dev/testing.md',
  'packages/core/src/a.ts',
]);
const context: LinkContext = {
  source: 'docs/guide/a.md',
  page: 'guide/a.md',
  pageOf: new Map([['docs/guide/b.md', 'guide/b.md']]),
  kind: (path) => (files.has(path) || path === 'docs/reference/tools.md' ? 'file' : undefined),
  github: 'https://github.test/r',
};

describe('links of a page', () => {
  it('points at the page when the target is one, else at GitHub, and refuses a missing target', () => {
    expect(siteLink('b.md#x', context)).toBe('./b.md#x');
    expect(siteLink('../dev/testing.md', context)).toBe(
      'https://github.test/r/blob/main/docs/dev/testing.md',
    );
    expect(siteLink('../../packages/core/src/a.ts', context)).toBe(
      'https://github.test/r/blob/main/packages/core/src/a.ts',
    );
    expect(siteLink('../reference/tools.md#get_order', context)).toBe('../tools/get_order.md');
    expect(siteLink('https://example.com/a', context)).toBe('https://example.com/a');
    expect(() => siteLink('nope.md', context)).toThrow('points at nothing');
    expect(() => siteLink('../../../outside.md', context)).toThrow('points at nothing');
  });

  it('leaves code alone', () => {
    const markdown = 'see [b](b.md) and `[no](x.md)` and [`code`](c.md)\n```\n[no](y.md) <!-- kept -->\n```';
    expect(mapLinks(markdown, () => 'T')).toBe(
      'see [b](T) and `[no](x.md)` and [`code`](T)\n```\n[no](y.md) <!-- kept -->\n```',
    );
    expect(stripComments(`a <!-- b --> c\n<!--\nd\n-->\n${markdown}`)).toContain('<!-- kept -->');
    expect(stripComments('a <!-- b --> c\n<!--\nd\n--> e')).toBe('a  c\n\n\n e');
  });

  it('gives a heading the anchor GitHub gives it', () => {
    expect(githubSlug('11. TLS and reverse proxy')).toBe('11-tls-and-reverse-proxy');
    expect(githubSlug('Writes (experimental)')).toBe('writes-experimental');
    expect(githubSlug('MB_URL / a  b')).toBe('mb_url--a--b');
  });
});

describe('navigation', () => {
  it('takes new files of a known folder, leaves the internal ones out and stops at an unknown folder', () => {
    const pages = selectDocs([
      'docs/reference/support.md',
      'docs/guide/verify-release.md',
      'docs/THREAT_MODEL.md',
      'docs/adr/README.md',
      'docs/tasks/README.md',
      'docs/pending-decisions/phase-9.md',
      'docs/LESSONS-LEARNED.md',
      'docs/dev/site.md',
      'docs/reference/tools.md',
    ]);
    expect(pages.map((p) => [p.folder, p.page]).sort()).toEqual([
      ['adr', 'adr/index.md'],
      ['guide', 'guide/verify-release.md'],
      ['reference', 'reference/support.md'],
      ['security', 'THREAT_MODEL.md'],
    ]);
    expect(() => selectDocs(['docs/runbooks/a.md'])).toThrow("is not part of the site's navigation");
  });
});
