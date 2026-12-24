// SPDX-License-Identifier: Apache-2.0
// Every internal link, asset and anchor of the built pages, and every link to a file of this repository on GitHub.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { headingAnchors } from './markdown.ts';
import { BASE, DIST, GITHUB, REPO } from './paths.ts';

/** Links to files of this repository, checked against the checkout: showing, listing and editing. */
export const OURS: readonly string[] = ['blob', 'tree', 'edit'].map((kind) => `${GITHUB}/${kind}/main/`);

export interface Page {
  readonly path: string;
  readonly links: readonly string[];
  /** What the browser loads by itself: images, scripts, stylesheets and the like. */
  readonly resources: readonly string[];
  readonly ids: ReadonlySet<string>;
}

const unescapeHtml = (s: string): string =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/** `<link>` relations that make the browser fetch something. */
const LOADING_REL = /\b(stylesheet|preload|modulepreload|prefetch|preconnect|dns-prefetch|icon|manifest)\b/;

export function parsePage(path: string, html: string): Page {
  const markup = html.replace(/(<script\b[^>]*>)[\s\S]*?<\/script\b[^>]*>/gi, '$1</script>');
  const tags = [
    ...markup.matchAll(/<(a|link|img|script|source|video|audio|track|iframe|embed|object)\b[^>]*>/gi),
  ];
  const links: string[] = [];
  const resources: string[] = [];
  for (const [tag, written = ''] of tags) {
    const name = written.toLowerCase();
    const attribute = (attr: string): string | undefined => {
      const value = new RegExp(`\\s${attr}="([^"]*)"`, 'i').exec(tag)?.[1];
      return value === undefined ? undefined : unescapeHtml(value);
    };
    const target = attribute('href') ?? attribute('src') ?? attribute('data');
    if (target !== undefined) links.push(target);
    if (name === 'a' || (name === 'link' && !LOADING_REL.test(attribute('rel') ?? ''))) continue;
    const set =
      attribute('srcset')
        ?.split(',')
        .map((s) => s.trim().split(/\s+/)[0] as string) ?? [];
    for (const loaded of [target, attribute('poster'), ...set])
      if (loaded !== undefined) resources.push(loaded);
  }
  return {
    path,
    links,
    resources,
    ids: new Set([...markup.matchAll(/\sid="([^"]*)"/g)].map((m) => unescapeHtml(m[1] as string))),
  };
}

export function readPages(): Page[] {
  return readdirSync(DIST, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.html'))
    .map((f) => parsePage(f.replace(/\\/g, '/'), readFileSync(join(DIST, f), 'utf8')));
}

/** A heading of a Markdown file, or lines of any file. A folder has no anchors to check. */
function hasAnchor(file: string, anchor: string, read: (file: string) => string | undefined): boolean {
  const text = read(file);
  if (text === undefined) return true;
  const lines = /^L(\d+)(?:C\d+)?(?:-L(\d+)(?:C\d+)?)?$/.exec(anchor);
  if (lines !== null) return Number(lines[2] ?? lines[1]) <= text.replace(/\n$/, '').split('\n').length;
  return !file.endsWith('.md') || headingAnchors(text).has(anchor);
}

export function brokenLinks(
  pages: readonly Page[],
  exists: (file: string) => boolean = (file) => existsSync(join(DIST, file)),
  inRepository: (file: string) => boolean = (file) => existsSync(join(REPO, file)),
  read: (file: string) => string | undefined = (file) =>
    statSync(join(REPO, file), { throwIfNoEntry: false })?.isFile()
      ? readFileSync(join(REPO, file), 'utf8')
      : undefined,
): string[] {
  const byPath = new Map(pages.map((p) => [p.path, p]));
  const broken: string[] = [];
  for (const page of pages) {
    // The policy allows nothing from elsewhere, so such a page would be published broken.
    for (const resource of page.resources)
      if (/^(?!data:)([a-z][a-z0-9+.-]*:|\/\/)/i.test(resource))
        broken.push(`${page.path}: ${resource} (loaded from another origin)`);
    for (const link of page.links) {
      const bad = (why: string) => broken.push(`${page.path}: ${link} (${why})`);
      const ours = OURS.find((p) => link.startsWith(p));
      if (ours !== undefined) {
        const [path = '', anchor] = link.slice(ours.length).split('#', 2);
        const file = decodeURIComponent(path);
        if (!inRepository(file)) bad('not in the repository');
        else if (anchor !== undefined && anchor !== '' && !hasAnchor(file, decodeURIComponent(anchor), read))
          bad('no such anchor in the file');
        continue;
      }
      if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(link)) continue;
      const url = new URL(link, `http://site${BASE}${page.path}`);
      const path = decodeURIComponent(url.pathname);
      if (!path.startsWith(BASE)) {
        bad('outside the base path');
        continue;
      }
      const rest = path.slice(BASE.length);
      const file = rest === '' || rest.endsWith('/') ? `${rest}index.html` : rest;
      const target = byPath.get(file);
      if (target === undefined && !exists(file)) bad('no such page or file');
      else if (
        url.hash.length > 1 &&
        target !== undefined &&
        !target.ids.has(decodeURIComponent(url.hash.slice(1)))
      )
        bad('no such anchor');
    }
  }
  return broken;
}
