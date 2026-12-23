// SPDX-License-Identifier: Apache-2.0
// The text changes the pages of docs/ need to work as a site. They stay written for GitHub: nothing here is a second
// copy of the text. Fenced blocks and code spans are never touched.
import { posix } from 'node:path';

/** Calls `edit` for every line outside fenced code blocks. */
function outsideFences(markdown: string, edit: (line: string) => string): string {
  let fence: string | undefined;
  return markdown
    .split('\n')
    .map((line) => {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence !== undefined) {
        if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
        return line;
      }
      if (marker !== undefined) {
        fence = marker;
        return line;
      }
      return edit(line);
    })
    .join('\n');
}

const fenceAt = (markdown: string, at: number): string | undefined => {
  const [, marker, rest = ''] = /^[ \t]*(`{3,}|~{3,})([^\n]*)/.exec(markdown.slice(at)) ?? [];
  // A backtick fence has no backtick after it: "```a```" is a code span.
  return marker?.startsWith('`') && rest.includes('`') ? undefined : marker;
};

/** The end of the line `at` is in, after its newline. */
const lineEnd = (markdown: string, at: number): number => {
  const end = markdown.indexOf('\n', at);
  return end === -1 ? markdown.length : end + 1;
};

/** Where the code span opened by the backticks at `at` ends, if it closes within its paragraph. */
function spanEnd(markdown: string, at: number, width: number): number | undefined {
  const rest = markdown.slice(at + width);
  const paragraph = rest.slice(0, /\n[ \t]*\n|\n[ \t]*(`{3,}|~{3,})/.exec(rest)?.index);
  for (const run of paragraph.matchAll(/`+/g))
    if (run[0].length === width) return at + width + run.index + width;
  return undefined;
}

/**
 * Removes HTML comments: the site renders with raw HTML off, where a comment would show as text. Fenced blocks and
 * code spans keep theirs, and a "<!--" that never closes is text unless it starts its line, as on GitHub.
 */
export function stripComments(markdown: string): string {
  let out = '';
  let at = 0;
  const keep = (end: number): void => {
    out += markdown.slice(at, end);
    at = end;
  };
  while (at < markdown.length) {
    const fence = at === 0 || markdown[at - 1] === '\n' ? fenceAt(markdown, at) : undefined;
    if (fence !== undefined) {
      keep(lineEnd(markdown, at));
      while (at < markdown.length) {
        const end = lineEnd(markdown, at);
        const line = markdown.slice(at, end).trim();
        keep(end);
        if (line.startsWith(fence) && line === (fence[0] as string).repeat(line.length)) break;
      }
    } else if (markdown[at] === '\\') {
      keep(Math.min(at + 2, markdown.length));
    } else if (markdown[at] === '`') {
      const width = (/^`+/.exec(markdown.slice(at)) as RegExpExecArray)[0].length;
      keep(spanEnd(markdown, at, width) ?? at + width);
    } else if (markdown.startsWith('<!--', at)) {
      const close = markdown.indexOf('-->', at + 4);
      const startsLine = markdown.slice(markdown.lastIndexOf('\n', at) + 1, at).trim() === '';
      if (close === -1 && !startsLine) keep(at + 4);
      else {
        const end = close === -1 ? markdown.length : close + 3;
        out += markdown.slice(at, end).replace(/[^\n]/g, '');
        at = end;
      }
    } else keep(at + 1);
  }
  return out;
}

/**
 * Front matter is configuration of the site: `head` adds scripts or a refresh, and `---js` is even run. No page of
 * docs/ needs any, so a page that starts with it stops the build. Check the text that will be written.
 */
export function refuseFrontMatter(source: string, staged: string): string {
  if (/^\s*---/.test(staged))
    throw new Error(`${source}: a page may not start with "---" (front matter is refused, docs/dev/site.md)`);
  return staged;
}

/** A plain title where HTML is expected: the theme writes sidebar entries and previous/next links with v-html. */
export const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A plain title inside a Markdown link. */
export const escapeMarkdown = (text: string): string => text.replace(/[\\`*_[\]<>&]/g, '\\$&');

/** The anchors GitHub gives the headings of a file. */
export function headingAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>();
  outsideFences(markdown, (line) => {
    const heading = /^ {0,3}#{1,6} (.+?)\s*#*$/.exec(line)?.[1];
    if (heading === undefined) return line;
    const slug = githubSlug(heading.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'));
    let anchor = slug;
    for (let n = 1; anchors.has(anchor); n++) anchor = `${slug}-${n}`;
    anchors.add(anchor);
    return line;
  });
  return anchors;
}

/** Gives every link and image target outside code to `map`. */
export function mapLinks(markdown: string, map: (target: string, image: boolean) => string): string {
  return outsideFences(markdown, (line) => {
    const spans = [...line.matchAll(/(`+)(?:(?!\1).)+\1/g)].map((m) => [m.index, m.index + m[0].length]);
    return line.replace(/\]\(([^()\s]+)\)/g, (whole, target: string, at: number) => {
      if (spans.some(([from = 0, to = 0]) => at >= from && at < to)) return whole;
      const opening = line.lastIndexOf('[', at);
      return `](${map(target, opening > 0 && line[opening - 1] === '!')})`;
    });
  });
}

export interface LinkContext {
  /** The source file, relative to the repository root. */
  readonly source: string;
  /** The page it becomes, relative to the site root. */
  readonly page: string;
  /** Repository path of a source file or folder to the page it became. */
  readonly pageOf: ReadonlyMap<string, string>;
  /** What the path is in the repository, or undefined if it is not there. */
  readonly kind: (path: string) => 'file' | 'dir' | undefined;
  readonly github: string;
  /** Called for an image, which has to be copied next to the pages. */
  readonly image?: (path: string) => string;
}

const relative = (from: string, to: string): string => {
  const path = posix.relative(posix.dirname(from), to);
  return path.startsWith('.') ? path : `./${path}`;
};

/**
 * A relative link of a repository file, as the site has to write it: to the page when the target is one, else to the
 * file on GitHub. A target that does not exist is an error.
 */
export function siteLink(target: string, context: LinkContext, image = false): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) return target;
  const [path = '', anchor] = target.split('#', 2);
  const hash = anchor === undefined ? '' : `#${anchor}`;
  const file = posix.normalize(posix.join(posix.dirname(context.source), path)).replace(/\/$/, '');
  const kind = file.startsWith('..') ? undefined : context.kind(file);
  if (kind === undefined) throw new Error(`${context.source}: the link "${target}" points at nothing`);
  // The one-page tool reference is a page per tool here.
  if (file === 'docs/reference/tools.md')
    return relative(context.page, anchor === undefined ? 'tools/index.md' : `tools/${anchor}.md`);
  const page = context.pageOf.get(file);
  if (page !== undefined) return `${relative(context.page, page)}${hash}`;
  if (image && context.image !== undefined) return relative(context.page, context.image(file));
  return `${context.github}/${kind === 'dir' ? 'tree' : 'blob'}/main/${file}${hash}`;
}

/** The anchor GitHub gives a heading, so that one link works in both places. */
export function githubSlug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');
}

/** The first level-one heading, as plain text. */
export function titleOf(markdown: string, fallback: string): string {
  let title: string | undefined;
  outsideFences(markdown, (line) => {
    title ??= /^# (.+)$/.exec(line)?.[1];
    return line;
  });
  return (title ?? fallback).replace(/`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
}

/** Puts a block right after the first level-one heading. */
export function afterTitle(markdown: string, block: string): string {
  if (block === '') return markdown;
  let done = false;
  const out = outsideFences(markdown, (line) => {
    if (done || !line.startsWith('# ')) return line;
    done = true;
    return `${line}\n\n${block}`;
  });
  return done ? out : `${block}\n\n${markdown}`;
}

/** One level-two section of a document, without its heading. */
export function section(markdown: string, heading: string): string {
  const lines = markdown.split('\n');
  const from = lines.findIndex((l) => l.startsWith(`## ${heading}`));
  if (from === -1) throw new Error(`no section "## ${heading}"`);
  const length = lines.slice(from + 1).findIndex((l) => l.startsWith('## '));
  return lines.slice(from + 1, length === -1 ? undefined : from + 1 + length).join('\n');
}
