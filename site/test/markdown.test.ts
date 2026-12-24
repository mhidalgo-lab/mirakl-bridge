// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  githubSlug,
  type LinkContext,
  mapLinks,
  siteLink,
  splitTitle,
  stripComments,
} from '../src/markdown.ts';
import { type Group, selectDocs, sidebar } from '../src/nav.ts';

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
    expect(siteLink('b.md#x', context)).toBe('/mirakl-bridge/guide/b.html#x');
    expect(siteLink('../dev/testing.md', context)).toBe(
      'https://github.test/r/blob/main/docs/dev/testing.md',
    );
    expect(siteLink('../../packages/core/src/a.ts', context)).toBe(
      'https://github.test/r/blob/main/packages/core/src/a.ts',
    );
    expect(siteLink('../reference/tools.md#get_order', context)).toBe('/mirakl-bridge/tools/get_order.html');
    expect(siteLink('../reference/tools.md', context)).toBe('/mirakl-bridge/tools.html');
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

  it('takes the title out of the text, and only the title', () => {
    expect(splitTitle('\n# A `b`\n\ntext\n```\n# c\n```', 'x')).toEqual({
      title: 'A b',
      body: 'text\n```\n# c\n```',
    });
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

describe('sidebar', () => {
  const page = (path: string, folder: string, title = path) => ({ page: `${path}.md`, folder, title });
  const built = sidebar(
    [
      page('adr/0040-new', 'adr', 'ADR-0040: Something new (Phase 9)'),
      page('adr/index', 'adr', 'Architecture decision records'),
      page('guide/a-new-guide', 'guide', 'A new guide'),
      page('guide/quickstart-local', 'guide', 'Quick start (local)'),
      page('guide/index', 'guide', 'Guides'),
      page('reference/admin-api', 'reference', 'Admin API'),
      page('security/index', 'security', 'Security'),
      page('NEW', '', 'New'),
    ],
    { Tools: [{ label: 'All tools', link: '/tools' }] },
  );
  const group = (label: string) => built.find((g) => g.label === label) as Group;
  const items = (label: string) => group(label).items.map((i) => i.label);

  it('places a page it knows, and takes a new one into the group of its folder by itself', () => {
    expect(items('Get started')).toEqual(['Quick start', 'A new guide']);
    expect(items('Access and security')).toEqual(['Security overview']);
    expect(items('Reference')).toEqual(['Admin API']);
    expect(items('Design')).toEqual(['New']);
    expect(items('Decisions')).toEqual(['All decisions', '0040 Something new']);
    expect(items('Tools')).toEqual(['All tools']);
  });

  it('closes the long lists only', () => {
    expect(built.filter((g) => g.collapsed).map((g) => g.label)).toEqual(['Security records', 'Decisions']);
  });
});
