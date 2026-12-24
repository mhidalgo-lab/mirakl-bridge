// SPDX-License-Identifier: Apache-2.0
// Writes the Markdown the site is built from into .build/content: the pages of docs/ with their links adjusted, a page
// per tool from the registry, a page per CLI command from the built CLI's help, and the landing page.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CORE_TOOLS, type ToolDefinition, VERSION } from '../../packages/core/src/index.ts';
import { repoFiles } from '../../scripts/files.ts';
import { REFERENCE_INTRO, renderToolBody, renderToolTable } from '../../scripts/tool-render.ts';
import { DETAILED_HELP, GUIDES, parseCommands } from './cli.ts';
import {
  escapeMarkdown,
  type LinkContext,
  mapLinks,
  pageUrl,
  refuseFrontMatter,
  siteLink,
  splitTitle,
  stripComments,
  titleOf,
} from './markdown.ts';
import { type Doc, FOLDERS, type Group, selectDocs, sidebar } from './nav.ts';
import { GITHUB, NAV, REPO, STAGE } from './paths.ts';
import { type Release, release, toolState } from './release.ts';

export interface Manifest {
  readonly version: string;
  /** The tag of the release, or the commit that stands in for it. */
  readonly releaseRef: string;
  readonly sidebar: Group[];
}

export interface Notice {
  readonly type: 'note' | 'caution';
  readonly title: string;
  readonly text: string;
  readonly link?: { readonly label: string; readonly href: string };
}

export interface FrontMatter {
  readonly title: string;
  /** Where the text is edited; generated pages have none. */
  readonly editUrl?: string;
  readonly notices?: readonly Notice[];
}

const read = (path: string): string => readFileSync(join(REPO, path), 'utf8');

/** The only front matter there is: the generator's. Each value is JSON, which YAML reads as data. */
export function withFrontMatter({ title, editUrl, notices = [] }: FrontMatter, body: string): string {
  const data = { title, editUrl: editUrl ?? false, notices };
  const lines = Object.entries(data).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return `---\n${lines.join('\n')}\n---\n\n${body}\n`;
}

function write(page: string, front: FrontMatter, body: string): void {
  const target = join(STAGE, page);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, withFrontMatter(front, body));
}

function kind(path: string): 'file' | 'dir' | undefined {
  const stat = statSync(join(REPO, path), { throwIfNoEntry: false });
  if (stat === undefined) return undefined;
  return stat.isDirectory() ? 'dir' : 'file';
}

/**
 * An image is copied next to the pages, so only an image may be: a `.md` file would become a page with front matter of
 * its own, and an SVG opened by itself runs its script on this origin, without the policy of the pages.
 */
export function refuseUnlessImage(source: string, path: string): void {
  if (!/\.(png|jpe?g|gif|webp|avif)$/i.test(path))
    throw new Error(
      `${source}: "${path}" cannot be an image of the site: use a png, jpg, gif, webp or avif file`,
    );
}

function contextFor(source: string, page: string, pageOf: ReadonlyMap<string, string>): LinkContext {
  return {
    source,
    page,
    pageOf,
    kind,
    github: GITHUB,
    image: (path) => {
      refuseUnlessImage(source, path);
      const copy = path.replace(/^docs\//, '');
      mkdirSync(dirname(join(STAGE, copy)), { recursive: true });
      copyFileSync(join(REPO, path), join(STAGE, copy));
      return copy;
    },
  };
}

const rewrite = (markdown: string, context: LinkContext): string =>
  mapLinks(stripComments(markdown), (target, image) => siteLink(target, context, image));

function newerNotices(state: 'new' | 'changed' | undefined): Notice[] {
  if (state === undefined) return [];
  const text =
    state === 'new'
      ? `This page is newer than release ${VERSION}. It may describe something that release does not have.`
      : `This page changed after release ${VERSION}. Parts of it may describe something that release does not have.`;
  return [{ type: 'note', title: `Not in ${VERSION}`, text }];
}

interface PageOfDocs {
  readonly page: string;
  readonly folder: string;
  readonly title: string;
}

function docPages(docs: readonly Doc[], pageOf: ReadonlyMap<string, string>, since: Release): PageOfDocs[] {
  return docs.map((doc) => {
    const markdown = read(doc.source);
    const { title, body } = splitTitle(rewrite(markdown, contextFor(doc.source, doc.page, pageOf)), doc.page);
    write(
      doc.page,
      {
        title,
        editUrl: `${GITHUB}/edit/main/${doc.source}`,
        notices: newerNotices(since.changed.get(doc.source)),
      },
      refuseFrontMatter(doc.source, body),
    );
    return { page: doc.page, folder: doc.folder, title };
  });
}

/** A folder without its own README gets an index, which keeps the address of the section. */
function sectionIndexes(pages: readonly PageOfDocs[]): PageOfDocs[] {
  return Object.entries(FOLDERS).flatMap(([folder, { title }]) => {
    const page = `${folder}/index.md`;
    if (folder === '' || pages.some((p) => p.page === page)) return [];
    const list = pages
      .filter((p) => p.folder === folder)
      .map((p) => `- [${escapeMarkdown(p.title)}](${pageUrl(p.page)})`);
    write(page, { title }, list.join('\n'));
    return [{ page, folder, title }];
  });
}

function toolNotices(t: ToolDefinition, state: 'new' | 'changed' | undefined): Notice[] {
  const notices: Notice[] = [];
  if (state !== undefined) {
    const text =
      state === 'new'
        ? `This tool is newer than release ${VERSION}.`
        : `This tool changed after release ${VERSION}. Its arguments or description differ from what that release has.`;
    notices.push({ type: 'note', title: `Not in ${VERSION}`, text });
  }
  if (t.kind !== 'read')
    notices.push({
      type: 'caution',
      title: 'Experimental write tool',
      text: 'It changes data on the marketplace. It is off unless every write switch is on, a person approves each call, and it was never checked against a real marketplace.',
      link: { label: 'Writes', href: `${pageUrl('guide/configuration.md')}#writes-experimental` },
    });
  return notices;
}

const capitalised = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

function toolPages(since: Release, pageOf: ReadonlyMap<string, string>): Group['items'] {
  const released = since.read('docs/reference/tools.md');
  const rows = renderToolTable((n) => `#${n}`);
  const state = (t: ToolDefinition) =>
    toolState(released, t.name, rows.find((r) => r.startsWith(`| [\`${t.name}\`]`)) ?? '', renderToolBody(t));
  for (const t of CORE_TOOLS) {
    const facts = [
      '| Fact | Value |',
      '|---|---|',
      `| Access | ${t.kind === 'read' ? 'read-only' : `${t.kind} (changes data)`} |`,
      `| Group | ${t.group} |`,
      `| Roles | ${t.roles.join(', ')} |`,
      `| Shop scope | ${t.shopScope} |`,
      `| Cost (most Mirakl requests per call) | ${t.cost} |`,
    ];
    write(
      `tools/${t.name}.md`,
      { title: t.name, notices: toolNotices(t, state(t)) },
      [...renderToolBody(t), '## Facts', '', ...facts].join('\n'),
    );
  }
  const intro = rewrite(
    REFERENCE_INTRO.replace('(docs/dev/tool-conventions.md)', '([conventions](../dev/tool-conventions.md))'),
    contextFor('docs/reference/tools.md', 'tools/index.md', pageOf),
  );
  write(
    'tools/index.md',
    { title: 'Tools' },
    [intro, '', ...renderToolTable((n) => pageUrl(`tools/${n}.md`))].join('\n'),
  );
  // Grouped as the tools are, each group closed, so that the other parts of the sidebar stay in sight.
  const groups = [...new Set(CORE_TOOLS.map((t) => t.group))];
  return [
    { label: 'All tools', link: '/tools' },
    ...groups.map((group) => ({
      label: group === 'writes' ? 'Writes (experimental)' : capitalised(group),
      collapsed: true,
      items: CORE_TOOLS.filter((t) => t.group === group).map((t) => ({
        label: t.name,
        link: `/tools/${t.name}`,
      })),
    })),
  ];
}

/** Runs the built CLI with an empty configuration and a home of its own, so nothing of this computer gets in. */
function cliHelp(args: readonly string[], home: string): string {
  const bin = join(REPO, 'apps', 'cli', 'dist', 'index.mjs');
  const run = spawnSync(process.execPath, [bin, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env['PATH'] ?? '', HOME: home },
    timeout: 30_000,
  });
  // A usage text printed for wrong arguments goes to stderr, after a line that says what was wrong.
  const text = run.stdout.trim() || run.stderr.slice(Math.max(0, run.stderr.indexOf('Usage:'))).trim();
  if (!text.includes('mirakl-bridge'))
    throw new Error(`no help from "mirakl-bridge ${args.join(' ')}": ${run.stderr}`);
  return text;
}

function commandPages(since: Release): Group['items'] {
  const notices: Notice[] = since.commandLineChanged
    ? [
        {
          type: 'note',
          title: `May differ from ${VERSION}`,
          text: `The code of the command line changed after release ${VERSION}. This help is printed by the newer build.`,
        },
      ]
    : [];
  const home = mkdtempSync(join(tmpdir(), 'mb-site-'));
  try {
    const help = cliHelp(['help'], home);
    const commands = parseCommands(help);
    const fence = (text: string) => ['```text', text, '```', ''];
    for (const { name, usage } of commands) {
      const detail = DETAILED_HELP[name];
      const guides = (GUIDES[name] ?? []).map(
        (source) =>
          `- [${escapeMarkdown(titleOf(read(source), source))}](${pageUrl(source.slice('docs/'.length))})`,
      );
      write(
        `cli/${name}.md`,
        { title: `mirakl-bridge ${name}`, notices },
        [
          ...fence(usage),
          ...(detail === undefined ? [] : ['## Help', '', ...fence(cliHelp(detail, home))]),
          ...(guides.length === 0 ? [] : ['## See also', '', ...guides]),
        ].join('\n'),
      );
    }
    write(
      'cli/index.md',
      { title: 'Command line', notices },
      [
        `What \`mirakl-bridge help\` prints in ${VERSION}, built from this checkout.`,
        '',
        ...commands.map((c) => `- [mirakl-bridge ${c.name}](${pageUrl(`cli/${c.name}.md`)})`),
        '',
        ...fence(help),
      ].join('\n'),
    );
    return [
      { label: 'All commands', link: '/cli' },
      ...commands.map((c) => ({ label: c.name, link: `/cli/${c.name}` })),
    ];
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export function stage(): Manifest {
  rmSync(STAGE, { recursive: true, force: true });
  const since = release(REPO, VERSION);
  // A file deleted and not committed is still listed by git.
  const docs = selectDocs(repoFiles().filter((f) => f.startsWith('docs/') && kind(f) === 'file'));
  const pageOf = new Map(docs.map((d) => [d.source, d.page]));
  for (const folder of Object.keys(FOLDERS))
    if (folder !== '') pageOf.set(`docs/${folder}`, `${folder}/index.md`);
  const pages = docPages(docs, pageOf, since);
  const manifest: Manifest = {
    version: VERSION,
    releaseRef: since.ref,
    sidebar: sidebar([...pages, ...sectionIndexes(pages)], {
      Tools: toolPages(since, pageOf),
      'Command line': commandPages(since),
    }),
  };
  mkdirSync(dirname(NAV), { recursive: true });
  writeFileSync(NAV, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** The CLI the command pages describe, built now so they are never of an older one. */
export function buildCli(): void {
  execFileSync('pnpm', ['--filter', 'mirakl-bridge', 'run', 'build'], { cwd: REPO, stdio: 'inherit' });
}
