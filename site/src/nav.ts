// SPDX-License-Identifier: Apache-2.0
// Which files of docs/ are pages, and where the sidebar puts them: groups by what the reader wants to do. A new file
// in a known folder appears by itself; a new folder stops the build until someone decides what it is.

export interface Link {
  readonly label: string;
  readonly link: string;
}
export interface Group {
  readonly label: string;
  readonly collapsed: boolean;
  readonly items: (Link | Group)[];
}

/** A folder of docs/ (`''` is docs/ itself): the title of its index and the sidebar group of its new files. */
export const FOLDERS: Readonly<Record<string, { readonly title: string; readonly group: string }>> = {
  guide: { title: 'Guides', group: 'Get started' },
  reference: { title: 'Reference', group: 'Reference' },
  security: { title: 'Security', group: 'Security records' },
  adr: { title: 'Decisions', group: 'Decisions' },
  '': { title: 'Design', group: 'Design' },
};

export const GROUPS = [
  'Get started',
  'Run a server',
  'Access and security',
  'Tools',
  'Command line',
  'Reference',
  'Security records',
  'Design',
  'Decisions',
] as const;
/** Long lists, closed until a page of theirs is read. */
const COLLAPSED = new Set<string>(['Security records', 'Decisions']);

/**
 * Pages with a place or a short label of their own, in the order shown. Everything else goes to the group of its
 * folder, after these, by file name and with its title.
 */
const PLACED: Readonly<Record<string, readonly [group: string | undefined, label: string]>> = {
  'guide/quickstart-local': ['Get started', 'Quick start'],
  'guide/clients': ['Get started', 'Clients'],
  'guide/configuration': ['Get started', 'Configuration'],
  'guide/troubleshooting': ['Get started', 'Troubleshooting'],
  'guide/self-hosting': ['Run a server', 'Self-hosting'],
  'guide/cloudflare': ['Run a server', 'Cloudflare'],
  'guide/cloudflare-limits': ['Run a server', 'Cloudflare limits'],
  'guide/observability': ['Run a server', 'Observability'],
  'guide/admin-panel': ['Access and security', 'Admin panel'],
  'guide/oauth': ['Access and security', 'OAuth'],
  'guide/verify-release': ['Access and security', 'Verify a release'],
  'security/index': ['Access and security', 'Security overview'],
  THREAT_MODEL: ['Access and security', 'Threat model'],
  'reference/compatibility': ['Reference', 'Compatibility'],
  'reference/performance': ['Reference', 'Performance'],
  'reference/support': ['Reference', 'Support'],
  'security/asvs-l2': [undefined, 'ASVS level 2'],
  'security/cryptography': [undefined, 'Cryptography'],
  'security/data-protection': [undefined, 'Data protection'],
  'security/evidence-map': [undefined, 'Evidence map'],
  'security/external-review-brief': [undefined, 'External review brief'],
  'security/logging': [undefined, 'Logging and audit'],
  'security/openssf-best-practices': [undefined, 'OpenSSF best practices'],
  'security/phase-4-review': [undefined, 'Review: identity and panel'],
  'security/phase-5-review': [undefined, 'Review: OAuth'],
  ARCHITECTURE: [undefined, 'Architecture'],
  RESEARCH: [undefined, 'Research'],
  ROADMAP: [undefined, 'Roadmap'],
  'adr/index': [undefined, 'All decisions'],
};

/** Not part of the site. Links to these go to GitHub. */
const LEFT_OUT = ['docs/dev/', 'docs/tasks/', 'docs/pending-decisions/', 'docs/LESSONS-LEARNED.md'];
/** Top-level files of docs/ that belong to another folder than docs/ itself. */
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
  const docs: Doc[] = [];
  for (const source of files) {
    if (!source.endsWith('.md') || GENERATED.includes(source)) continue;
    if (LEFT_OUT.some((l) => source === l || (l.endsWith('/') && source.startsWith(l)))) continue;
    const path = source.slice('docs/'.length);
    const folder = MOVED[source] ?? (path.includes('/') ? path.slice(0, path.indexOf('/')) : '');
    if (!(folder in FOLDERS))
      throw new Error(
        `${source}: docs/${folder}/ is not part of the site's navigation. Add it to FOLDERS or LEFT_OUT in site/src/nav.ts.`,
      );
    docs.push({ source, folder, page: path.replace(/(^|\/)README\.md$/, '$1index.md') });
  }
  return docs.sort((a, b) => (a.source < b.source ? -1 : 1));
}

/** The label of a page without one of its own. A decision record is found by its number. */
const shortTitle = (title: string): string =>
  title.replace(/^ADR-(\d+)[:.]?\s*/, '$1 ').replace(/\s*\(Phase \d+[^)]*\)$/, '');

const order = Object.keys(PLACED);
const rank = (key: string): number => {
  const at = order.indexOf(key);
  return at === -1 ? order.length : at;
};

/**
 * The sidebar. `pages` are the pages of docs/ and the generated indexes, with their titles; `generated` are the whole
 * groups that do not come from docs/.
 */
export function sidebar(
  pages: readonly { readonly page: string; readonly folder: string; readonly title: string }[],
  generated: Readonly<Record<string, Group['items']>>,
): Group[] {
  const groups = new Map<string, { key: string; item: Link }[]>(GROUPS.map((g) => [g, []]));
  for (const { page, folder, title } of pages) {
    const key = page.replace(/\.md$/, '');
    const placed = PLACED[key];
    const group = placed?.[0] ?? (FOLDERS[folder] as { group: string }).group;
    // Its other indexes are only for the old addresses of the sections.
    if (key.endsWith('/index') && placed === undefined) continue;
    const link = `/${key.replace(/\/index$/, '')}`;
    groups.get(group)?.push({ key, item: { label: placed?.[1] ?? shortTitle(title), link } });
  }
  return GROUPS.map((label) => ({
    label,
    collapsed: COLLAPSED.has(label),
    items:
      generated[label] ??
      (groups.get(label) as { key: string; item: Link }[])
        // An index heads its list.
        .sort(
          (a, b) =>
            Number(b.key === 'adr/index') - Number(a.key === 'adr/index') ||
            rank(a.key) - rank(b.key) ||
            (a.key < b.key ? -1 : 1),
        )
        .map((e) => e.item),
  }));
}
