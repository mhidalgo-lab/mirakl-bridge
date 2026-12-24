// SPDX-License-Identifier: Apache-2.0
// How Markdown becomes HTML. A document or a tool description is data: its HTML and its directives are shown as
// written, never parsed into elements. Headings get the anchors GitHub gives them.
import type { UnifiedProcessorOptions } from '@astrojs/markdown-remark';
import { githubSlug } from './markdown.ts';

interface Node {
  type: string;
  tagName?: string | undefined;
  value?: string | undefined;
  children?: Node[] | undefined;
  properties?: Record<string, unknown> | undefined;
  url?: string | undefined;
  identifier?: string | undefined;
  position?: { start: { offset?: number | undefined }; end: { offset?: number | undefined } } | undefined;
}
interface File {
  readonly value: unknown;
  readonly data: { readonly astro?: { readonly frontmatter?: Readonly<Record<string, unknown>> } };
}

/** Where only text and inline elements may be. */
const PHRASING = new Set([
  'paragraph',
  'heading',
  'emphasis',
  'strong',
  'delete',
  'link',
  'linkReference',
  'tableCell',
]);
const DIRECTIVES = new Set(['textDirective', 'leafDirective', 'containerDirective']);

/**
 * Whether a link or image may be followed: http, https, mailto, or relative. Spaces and control characters are
 * ignored, as in an address a browser would be lenient with, so none hides a scheme.
 */
export function safeUrl(url: string): boolean {
  const bare = url
    .replace(/%(?:[01][0-9a-f]|20|7f)/gi, '')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is removed.
    .replace(/[\u0000-\u0020\u007f-\u009f]/g, '');
  const scheme = /^([^/?#]*?):/.exec(bare)?.[1];
  return scheme === undefined || /^(https?|mailto)$/i.test(scheme);
}

/**
 * Replaces every HTML and directive node with the text it was written as. It runs before the theme's own transforms,
 * which would turn `:::note` into a box and let raw HTML through. A link or image with another scheme than those of
 * `safeUrl` (`javascript:`, `data:`) is shown as text too.
 */
export function remarkAsWritten() {
  return (tree: Node, file: File): void => {
    const source = String(file.value);
    const written = (node: Node): string => {
      const { start, end } = node.position ?? { start: {}, end: {} };
      if (start.offset === undefined || end.offset === undefined)
        throw new Error(`a ${node.type} without a position: it cannot be shown as written`);
      return source.slice(start.offset, end.offset);
    };
    // What a reference such as `[a][b]` points at is in its definition, anywhere in the file.
    const unsafe = new Set<string>();
    const collect = (node: Node): void => {
      if (node.type === 'definition' && !safeUrl(node.url ?? '')) unsafe.add(node.identifier ?? '');
      node.children?.forEach(collect);
    };
    collect(tree);
    const refused = (node: Node): boolean => {
      if (node.type === 'linkReference' || node.type === 'imageReference')
        return unsafe.has(node.identifier ?? '');
      return ['link', 'image', 'definition'].includes(node.type) && !safeUrl(node.url ?? '');
    };
    const walk = (parent: Node): void => {
      // A leaf is left without the key: MDX reads `children: undefined` as a list and fails.
      if (parent.children === undefined) return;
      parent.children = parent.children.map((node) => {
        if (node.type !== 'html' && !DIRECTIVES.has(node.type) && !refused(node)) {
          walk(node);
          return node;
        }
        // A block of several lines stays readable as code.
        if (node.type === 'containerDirective') return { type: 'code', value: written(node) };
        const text: Node = {
          type: 'text',
          value: node.type === 'html' ? (node.value as string) : written(node),
        };
        return PHRASING.has(parent.type) || node.type === 'textDirective'
          ? text
          : { type: 'paragraph', children: [text] };
      });
    };
    walk(tree);
  };
}

const textOf = (node: Node): string =>
  node.type === 'text' ? (node.value as string) : (node.children ?? []).map(textOf).join('');

/** The theme keeps an id that is already there, so these are the anchors of the page and of its contents list. */
export function rehypeGithubIds() {
  return (tree: Node, file: File): void => {
    const used = new Set<string>();
    const unique = (text: string): string => {
      const slug = githubSlug(text);
      let id = slug;
      for (let n = 1; used.has(id); n++) id = `${slug}-${n}`;
      used.add(id);
      return id;
    };
    // The title is the first heading of the file, though not of this text.
    const title = file.data.astro?.frontmatter?.['title'];
    if (typeof title === 'string') unique(title);
    const walk = (node: Node): void => {
      if (node.type === 'element' && /^h[1-6]$/.test(node.tagName ?? '')) {
        node.properties = { ...node.properties, id: unique(textOf(node)) };
      }
      node.children?.forEach(walk);
    };
    walk(tree);
  };
}

const elementsIn = (node: Node, tag: string): Node[] =>
  (node.children ?? []).flatMap((c) => [...(c.tagName === tag ? [c] : []), ...elementsIn(c, tag)]);

const ROLES: Readonly<Record<string, string>> = {
  table: 'table',
  thead: 'rowgroup',
  tbody: 'rowgroup',
  tr: 'row',
  th: 'columnheader',
  td: 'cell',
};

/**
 * A table of arguments is stacked on a phone (astro/styles.css). The roles are written out because a browser drops
 * them from a table that is not displayed as one. "yes" under "Required" reads "required" there, away from its header.
 */
function argumentTable(table: Node): void {
  table.properties = { ...table.properties, className: ['mb-args'] };
  const mark = (node: Node): void => {
    const role = ROLES[node.tagName ?? ''];
    if (role !== undefined) node.properties = { ...node.properties, role };
    node.children?.forEach(mark);
  };
  mark(table);
  const span = (className: string, value: string): Node => ({
    type: 'element',
    tagName: 'span',
    properties: { className: [className] },
    children: [{ type: 'text', value }],
  });
  for (const row of elementsIn(table, 'tr')) {
    const required = elementsIn(row, 'td')[2];
    if (required !== undefined && textOf(required) === 'yes')
      required.children = [span('mb-wide', 'yes'), span('mb-narrow', 'required')];
  }
}

/**
 * A wide table scrolls sideways on a phone, so the keyboard has to reach it; one of arguments is marked to be
 * stacked instead.
 */
export function rehypeTables() {
  return (tree: Node): void => {
    const walk = (node: Node): void => {
      if (node.tagName === 'table') {
        node.properties = { ...node.properties, tabIndex: 0 };
        const first = elementsIn(node, 'th')[0];
        if (first !== undefined && textOf(first) === 'Argument') argumentTable(node);
      }
      node.children?.forEach(walk);
    };
    walk(tree);
  };
}

/**
 * How code blocks are drawn. A first line such as `// a.ts` stays in the block, and a `diff` block keeps its `+` and
 * `-` (the line markers would cut them off): code is shown as written.
 */
export const CODE_BLOCKS = { frames: { extractFileNameFromCode: false }, textMarkers: false } as const;

type Plugins<Kind extends 'remarkPlugins' | 'rehypePlugins'> = NonNullable<UnifiedProcessorOptions[Kind]>;

export const MARKDOWN: UnifiedProcessorOptions = {
  // Typed on the few fields they read, not on the whole syntax tree.
  remarkPlugins: [remarkAsWritten] as unknown as Plugins<'remarkPlugins'>,
  rehypePlugins: [rehypeGithubIds, rehypeTables] as unknown as Plugins<'rehypePlugins'>,
  // Punctuation as written.
  smartypants: false,
};
