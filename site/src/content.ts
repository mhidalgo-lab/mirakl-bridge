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
  afterTitle,
  escapeHtml,
  escapeMarkdown,
  type LinkContext,
  mapLinks,
  refuseFrontMatter,
  section,
  siteLink,
  stripComments,
  titleOf,
} from './markdown.ts';
import { type Doc, SECTIONS, selectDocs } from './nav.ts';
import { GITHUB, NAV, REPO, SITE, STAGE } from './paths.ts';
import { type Release, release, toolState } from './release.ts';

export interface NavItem {
  readonly text: string;
  readonly link: string;
}
export interface NavGroup {
  readonly text: string;
  readonly collapsed: boolean;
  readonly items: NavItem[];
}
export interface Manifest {
  readonly version: string;
  readonly sidebar: NavGroup[];
}

const read = (path: string): string => readFileSync(join(REPO, path), 'utf8');

function write(page: string, text: string): void {
  const target = join(STAGE, page);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

function kind(path: string): 'file' | 'dir' | undefined {
  const stat = statSync(join(REPO, path), { throwIfNoEntry: false });
  if (stat === undefined) return undefined;
  return stat.isDirectory() ? 'dir' : 'file';
}

const link = (page: string): string => `/${page.replace(/(index)?\.md$/, '')}`;
const notice = (type: 'info' | 'warning', title: string, text: string): string =>
  `::: ${type} ${title}\n${text}\n:::`;

function contextFor(source: string, page: string, pageOf: ReadonlyMap<string, string>): LinkContext {
  return {
    source,
    page,
    pageOf,
    kind,
    github: GITHUB,
    image: (path) => {
      const copy = path.replace(/^docs\//, '');
      mkdirSync(dirname(join(STAGE, copy)), { recursive: true });
      copyFileSync(join(REPO, path), join(STAGE, copy));
      return copy;
    },
  };
}

const rewrite = (markdown: string, context: LinkContext): string =>
  mapLinks(stripComments(markdown), (target, image) => siteLink(target, context, image));

function newerNotice(state: 'new' | 'changed' | undefined): string {
  if (state === undefined) return '';
  const text =
    state === 'new'
      ? `This page is newer than release ${VERSION}. It may describe something that release does not have.`
      : `This page changed after release ${VERSION}. Parts of it may describe something that release does not have.`;
  return notice('info', `Not in ${VERSION}`, text);
}

function docPages(docs: readonly Doc[], pageOf: ReadonlyMap<string, string>, since: Release): NavGroup[] {
  const titles = new Map<string, string>();
  for (const doc of docs) {
    const markdown = read(doc.source);
    titles.set(doc.page, titleOf(markdown, doc.page));
    const body = rewrite(markdown, contextFor(doc.source, doc.page, pageOf));
    write(
      doc.page,
      afterTitle(refuseFrontMatter(doc.source, body), newerNotice(since.changed.get(doc.source))),
    );
  }
  return SECTIONS.map((s) => {
    const pages = docs.filter((d) => d.folder === s.folder);
    const items = pages.map((d) => ({
      // The full title of a decision record is long; its number finds it.
      text: (titles.get(d.page) as string).replace(/^ADR-(\d+)[:.]?\s*/, '$1 '),
      link: link(d.page),
    }));
    return { text: s.text, collapsed: s.folder === 'adr' || s.folder === '', items };
  });
}

/** A folder without its own README gets an index, so the top navigation has somewhere to go. */
function sectionIndexes(docs: readonly Doc[], groups: readonly NavGroup[]): void {
  SECTIONS.forEach((s, i) => {
    if (s.folder === '' || docs.some((d) => d.page === `${s.folder}/index.md`)) return;
    const items = groups[i]?.items ?? [];
    const list = items.map((item) => {
      const page = docs.find((d) => link(d.page) === item.link)?.page as string;
      const to = page.startsWith(`${s.folder}/`) ? `./${page.slice(s.folder.length + 1)}` : `../${page}`;
      return `- [${escapeMarkdown(item.text)}](${to})`;
    });
    write(`${s.folder}/index.md`, `# ${s.text}\n\n${list.join('\n')}\n`);
  });
}

function toolNotice(state: 'new' | 'changed' | undefined): string {
  if (state === undefined) return '';
  const text =
    state === 'new'
      ? `This tool is newer than release ${VERSION}.`
      : `This tool changed after release ${VERSION}. Its arguments or description differ from what that release has.`;
  return notice('info', `Not in ${VERSION}`, text);
}

function toolPages(since: Release, pageOf: ReadonlyMap<string, string>): NavGroup {
  const released = since.read('docs/reference/tools.md');
  const rows = renderToolTable((n) => `#${n}`);
  const state = (t: ToolDefinition) =>
    toolState(released, t.name, rows.find((r) => r.startsWith(`| [\`${t.name}\`]`)) ?? '', renderToolBody(t));
  const writes = (t: ToolDefinition): boolean => t.kind !== 'read';
  for (const t of CORE_TOOLS) {
    const page = `tools/${t.name}.md`;
    const notices = [
      toolNotice(state(t)),
      writes(t)
        ? notice(
            'warning',
            'Experimental write tool',
            `It changes data on the marketplace. It is off unless every write switch is on, a person approves each call, and it was never checked against a real marketplace. See [Writes](../guide/configuration.md#writes-experimental).`,
          )
        : '',
    ].filter((n) => n !== '');
    const facts = [
      '| Fact | Value |',
      '|---|---|',
      `| Access | ${writes(t) ? `${t.kind} (changes data)` : 'read-only'} |`,
      `| Group | ${t.group} |`,
      `| Roles | ${t.roles.join(', ')} |`,
      `| Shop scope | ${t.shopScope} |`,
      `| Cost (most Mirakl requests per call) | ${t.cost} |`,
    ];
    write(
      page,
      [
        `# ${t.name}`,
        '',
        ...notices.flatMap((n) => [n, '']),
        ...renderToolBody(t),
        '## Facts',
        '',
        ...facts,
        '',
      ].join('\n'),
    );
  }
  const intro = rewrite(
    REFERENCE_INTRO.replace('(docs/dev/tool-conventions.md)', '([conventions](../dev/tool-conventions.md))'),
    contextFor('docs/reference/tools.md', 'tools/index.md', pageOf),
  );
  write('tools/index.md', ['# Tools', '', intro, '', ...renderToolTable((n) => `./${n}.md`)].join('\n'));
  return {
    text: 'Tools',
    collapsed: true,
    items: CORE_TOOLS.map((t) => ({
      text: writes(t) ? `${t.name} (experimental)` : t.name,
      link: `/tools/${t.name}`,
    })),
  };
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

function commandPages(since: Release): NavGroup {
  const newer = since.commandLineChanged
    ? [
        notice(
          'info',
          `May differ from ${VERSION}`,
          `The code of the command line changed after release ${VERSION}. This help is printed by the newer build.`,
        ),
        '',
      ]
    : [];
  const home = mkdtempSync(join(tmpdir(), 'mb-site-'));
  try {
    const help = cliHelp(['help'], home);
    const commands = parseCommands(help);
    const fence = (text: string) => ['```text', text, '```', ''];
    for (const { name, usage } of commands) {
      const page = `cli/${name}.md`;
      const detail = DETAILED_HELP[name];
      const guides = (GUIDES[name] ?? []).map((source) => {
        return `- [${escapeMarkdown(titleOf(read(source), source))}](../${source.slice('docs/'.length)})`;
      });
      write(
        page,
        [
          `# mirakl-bridge ${name}`,
          '',
          ...newer,
          ...fence(usage),
          ...(detail === undefined ? [] : ['## Help', '', ...fence(cliHelp(detail, home))]),
          ...(guides.length === 0 ? [] : ['## See also', '', ...guides, '']),
        ].join('\n'),
      );
    }
    write(
      'cli/index.md',
      [
        '# Command line',
        '',
        ...newer,
        `What \`mirakl-bridge help\` prints in ${VERSION}, built from this checkout.`,
        '',
        ...commands.map((c) => `- [mirakl-bridge ${c.name}](./${c.name}.md)`),
        '',
        ...fence(help),
      ].join('\n'),
    );
    return {
      text: 'Command line',
      collapsed: true,
      items: commands.map((c) => ({ text: c.name, link: `/cli/${c.name}` })),
    };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function landingPage(pageOf: ReadonlyMap<string, string>): void {
  const quickStart = rewrite(
    section(read('README.md'), 'Quick start'),
    contextFor('README.md', 'index.md', pageOf),
  );
  const template = readFileSync(join(SITE, 'pages', 'index.md'), 'utf8');
  write(
    'index.md',
    stripComments(template).replaceAll('%VERSION%', VERSION).replace('%QUICK_START%', quickStart.trim()),
  );
}

/** Titles are plain text up to here. */
export const sidebarHtml = (groups: readonly NavGroup[]): NavGroup[] =>
  groups.map((g) => ({ ...g, items: g.items.map((i) => ({ ...i, text: escapeHtml(i.text) })) }));

export function stage(): Manifest {
  rmSync(STAGE, { recursive: true, force: true });
  const since = release(REPO, VERSION);
  // A file deleted and not committed is still listed by git.
  const docs = selectDocs(repoFiles().filter((f) => f.startsWith('docs/') && kind(f) === 'file'));
  const pageOf = new Map(docs.map((d) => [d.source, d.page]));
  for (const s of SECTIONS) if (s.folder !== '') pageOf.set(`docs/${s.folder}`, `${s.folder}/index.md`);
  const [guides, reference, security, adr, project] = docPages(docs, pageOf, since);
  sectionIndexes(docs, [guides, reference, security, adr, project] as NavGroup[]);
  const tools = toolPages(since, pageOf);
  const commands = commandPages(since);
  landingPage(pageOf);
  const sidebar = [guides, tools, commands, reference, security, adr, project] as NavGroup[];
  const manifest = { version: VERSION, sidebar: sidebarHtml(sidebar) };
  writeFileSync(NAV, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** The CLI the command pages describe, built now so they are never of an older one. */
export function buildCli(): void {
  execFileSync('pnpm', ['--filter', 'mirakl-bridge', 'run', 'build'], { cwd: REPO, stdio: 'inherit' });
}
