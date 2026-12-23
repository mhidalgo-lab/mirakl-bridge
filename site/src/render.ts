// SPDX-License-Identifier: Apache-2.0
// VitePress compiles every page as a Vue template. The pages are only text, so the whole body is marked v-pre:
// "{{ ... }}" in a document or a tool description is shown as written and never evaluated.
import type { MarkdownOptions } from 'vitepress';
import { githubSlug } from './markdown.ts';

type MarkdownIt = Parameters<NonNullable<MarkdownOptions['config']>>[0];

export function vpre(md: MarkdownIt): void {
  md.core.ruler.push('mb-v-pre', (state) => {
    if (state.inlineMode) return;
    const open = new state.Token('html_block', '', 0);
    open.content = '<div v-pre>\n';
    const close = new state.Token('html_block', '', 0);
    close.content = '</div>\n';
    state.tokens.unshift(open);
    state.tokens.push(close);
  });
}

export const MARKDOWN: MarkdownOptions = {
  // Raw HTML off: text such as a tool description is shown, never parsed. No `{...}` attributes for the same reason.
  html: false,
  attrs: false,
  // `<!-- @include: path -->` (which also works inside a fence) and `<<< path` would publish files of the machine
  // that builds. Both are off, so such text is only text.
  include: false,
  snippet: false,
  math: false,
  anchor: { slugify: githubSlug },
  theme: { light: 'github-light-high-contrast', dark: 'github-dark-high-contrast' },
  config: vpre,
};
