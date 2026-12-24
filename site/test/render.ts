// SPDX-License-Identifier: Apache-2.0
// Markdown to HTML as the site does it: our plugins and then the theme's, which turn directives into boxes.
import { createMarkdownProcessor } from '@astrojs/markdown-remark';
import remarkDirective from 'remark-directive';
import { MARKDOWN } from '../src/render.ts';

const processor = createMarkdownProcessor({
  ...MARKDOWN,
  remarkPlugins: [...(MARKDOWN.remarkPlugins ?? []), remarkDirective],
  syntaxHighlight: false,
});

export async function render(markdown: string, frontmatter: Record<string, unknown> = {}) {
  return (await processor).render(markdown, { frontmatter });
}
