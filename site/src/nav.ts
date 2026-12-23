// SPDX-License-Identifier: Apache-2.0
// Which files of docs/ are pages, and in which section. A new file in a known folder appears by itself; a new folder
// stops the build until someone decides what it is.

export interface Section {
  readonly text: string;
  readonly folder: string;
  /** Files listed first, in this order. The rest follow by name. */
  readonly first: readonly string[];
}

export const SECTIONS: readonly Section[] = [
  {
    text: 'Guides',
    folder: 'guide',
    first: [
      'quickstart-local',
      'clients',
      'configuration',
      'self-hosting',
      'cloudflare',
      'admin-panel',
      'oauth',
      'observability',
      'troubleshooting',
    ],
  },
  { text: 'Reference', folder: 'reference', first: ['compatibility'] },
  { text: 'Security', folder: 'security', first: [] },
  { text: 'Decisions (ADR)', folder: 'adr', first: ['README'] },
  { text: 'Project', folder: '', first: ['ARCHITECTURE', 'RESEARCH', 'ROADMAP'] },
];

/** Not part of the site. Links to these go to GitHub. */
const LEFT_OUT = ['docs/dev/', 'docs/tasks/', 'docs/pending-decisions/', 'docs/LESSONS-LEARNED.md'];
/** Top-level files of docs/ that belong to another section than "Project". */
const MOVED: Readonly<Record<string, string>> = { 'docs/THREAT_MODEL.md': 'security' };
/** Generated from the tool definitions as a page per tool. */
const GENERATED = ['docs/reference/tools.md'];

export interface Doc {
  readonly source: string;
  readonly page: string;
  readonly folder: string;
}

/** `files` are repository paths under docs/. */
export function selectDocs(files: readonly string[]): Doc[] {
  const known = new Set(SECTIONS.map((s) => s.folder));
  const docs: Doc[] = [];
  for (const source of files) {
    if (!source.endsWith('.md') || GENERATED.includes(source)) continue;
    if (LEFT_OUT.some((l) => source === l || (l.endsWith('/') && source.startsWith(l)))) continue;
    const path = source.slice('docs/'.length);
    const folder = MOVED[source] ?? (path.includes('/') ? path.slice(0, path.indexOf('/')) : '');
    if (!known.has(folder))
      throw new Error(
        `${source}: docs/${folder}/ is not part of the site's navigation. Add it to SECTIONS or LEFT_OUT in site/src/nav.ts.`,
      );
    docs.push({ source, folder, page: path.replace(/(^|\/)README\.md$/, '$1index.md') });
  }
  const rank = (d: Doc): number => {
    const first = SECTIONS.find((s) => s.folder === d.folder)?.first ?? [];
    const at = first.indexOf(d.source.replace(/^.*\/|\.md$/g, ''));
    return at === -1 ? first.length : at;
  };
  return docs.sort((a, b) => rank(a) - rank(b) || (a.source < b.source ? -1 : 1));
}
