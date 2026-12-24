// SPDX-License-Identifier: Apache-2.0
// Markdown to HTML as the site does it: our plugins, then the theme's own, which would turn directives into boxes.
import { pathToFileURL } from 'node:url';
import { createMarkdownProcessor } from '@astrojs/markdown-remark';
// The package exports no way to its plugins; this is the file its integration loads them from.
import {
  remarkDirectivesRestoration,
  starlightRehypePlugins,
  starlightRemarkPlugins,
} from '../node_modules/@astrojs/starlight/dist/integrations/remark-rehype.js';
import { SITE } from '../src/paths.ts';
import { MARKDOWN } from '../src/render.ts';

/** The theme transforms only files of its own content folder. */
const file = pathToFileURL(`${SITE}astro/content/docs/test.md`);
const theme = {
  starlightConfig: { markdown: { processedDirs: [], headingLinks: true } },
  astroConfig: { root: pathToFileURL(SITE), srcDir: pathToFileURL(`${SITE}astro/`) },
  useTranslations: () => Object.assign((key: string) => key, { all: () => ({}) }),
  absolutePathToLang: () => 'en',
} as unknown as Parameters<typeof starlightRemarkPlugins>[0];

type Options = NonNullable<Parameters<typeof createMarkdownProcessor>[0]>;

async function processor(ours: typeof MARKDOWN) {
  const theirs = {
    remark: [...starlightRemarkPlugins(theme), remarkDirectivesRestoration],
    rehype: starlightRehypePlugins(theme),
  };
  return createMarkdownProcessor({
    ...ours,
    remarkPlugins: [...(ours.remarkPlugins ?? []), ...theirs.remark] as Options['remarkPlugins'],
    rehypePlugins: [...(ours.rehypePlugins ?? []), ...theirs.rehype] as Options['rehypePlugins'],
    syntaxHighlight: false,
  } as Options);
}

const withOurs = processor(MARKDOWN);
const withoutOurs = processor({});

export async function render(markdown: string, frontmatter: Record<string, unknown> = {}) {
  return (await withOurs).render(markdown, { fileURL: file, frontmatter });
}

/** What the theme would do by itself: the control of a test that says something stays text. */
export async function renderWithoutOurs(markdown: string) {
  return (await withoutOurs).render(markdown, { fileURL: file, frontmatter: {} });
}
