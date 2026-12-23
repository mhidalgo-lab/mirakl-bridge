// SPDX-License-Identifier: Apache-2.0
// Every internal link, asset and anchor of the built pages, and every link to a file of this repository on GitHub.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASE, DIST, GITHUB, REPO } from './paths.ts';

export interface Page {
  readonly path: string;
  readonly links: readonly string[];
  readonly ids: ReadonlySet<string>;
}

const unescapeHtml = (s: string): string =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

export function parsePage(path: string, html: string): Page {
  const markup = html.replace(/(<script\b[^>]*>)[\s\S]*?<\/script>/g, '$1</script>');
  const tags = [...markup.matchAll(/<(?:a|link|img|script)\b[^>]*>/g)].map((m) => m[0]);
  return {
    path,
    links: tags.flatMap((tag) => {
      const value = /\s(?:href|src)="([^"]*)"/.exec(tag)?.[1];
      return value === undefined ? [] : [unescapeHtml(value)];
    }),
    ids: new Set([...markup.matchAll(/\sid="([^"]*)"/g)].map((m) => unescapeHtml(m[1] as string))),
  };
}

export function readPages(): Page[] {
  return readdirSync(DIST, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.html'))
    .map((f) => parsePage(f.replace(/\\/g, '/'), readFileSync(join(DIST, f), 'utf8')));
}

export function brokenLinks(
  pages: readonly Page[],
  exists: (file: string) => boolean = (file) => existsSync(join(DIST, file)),
  inRepository: (file: string) => boolean = (file) => existsSync(join(REPO, file)),
): string[] {
  const byPath = new Map(pages.map((p) => [p.path, p]));
  const broken: string[] = [];
  for (const page of pages) {
    for (const link of page.links) {
      const bad = (why: string) => broken.push(`${page.path}: ${link} (${why})`);
      const ours = [`${GITHUB}/blob/main/`, `${GITHUB}/tree/main/`].find((p) => link.startsWith(p));
      if (ours !== undefined) {
        const file = link.slice(ours.length).split('#')[0] as string;
        if (!inRepository(decodeURIComponent(file))) bad('not in the repository');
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
