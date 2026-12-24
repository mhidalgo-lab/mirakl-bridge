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
 * Replaces every HTML and directive node with the text it was written as. It runs before the theme's own transforms,
 * which would turn `:::note` into a box and let raw HTML through.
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
    const walk = (parent: Node): void => {
      parent.children = parent.children?.map((node) => {
        if (node.type !== 'html' && !DIRECTIVES.has(node.type)) {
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
      }) as Node[];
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

/** A wide table scrolls sideways on a phone, so the keyboard has to reach it. */
export function rehypeFocusableTables() {
  return (tree: Node): void => {
    const walk = (node: Node): void => {
      if (node.tagName === 'table') node.properties = { ...node.properties, tabIndex: 0 };
      node.children?.forEach(walk);
    };
    walk(tree);
  };
}

type Plugins<Kind extends 'remarkPlugins' | 'rehypePlugins'> = NonNullable<UnifiedProcessorOptions[Kind]>;

export const MARKDOWN: UnifiedProcessorOptions = {
  // Typed on the few fields they read, not on the whole syntax tree.
  remarkPlugins: [remarkAsWritten] as unknown as Plugins<'remarkPlugins'>,
  rehypePlugins: [rehypeGithubIds, rehypeFocusableTables] as unknown as Plugins<'rehypePlugins'>,
  // Punctuation as written.
  smartypants: false,
};
