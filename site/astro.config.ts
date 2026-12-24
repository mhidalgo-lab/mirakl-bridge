// SPDX-License-Identifier: Apache-2.0
// The content and the sidebar are written by src/content.ts before Astro runs (docs/dev/site.md). No setting here may
// make the browser fetch from another origin, and no script may be written into a page unless csp.ts knows its hash.
import { readFileSync } from 'node:fs';
import { unified } from '@astrojs/markdown-remark';
import starlight from '@astrojs/starlight';
import { defineConfig, passthroughImageService } from 'astro/config';
import type { Manifest } from './src/content.ts';
import { BASE, GITHUB, NAV } from './src/paths.ts';
import { MARKDOWN } from './src/render.ts';

const { sidebar } = JSON.parse(readFileSync(NAV, 'utf8')) as Manifest;
const component = (name: string) => `./astro/components/${name}.astro`;

export default defineConfig({
  base: BASE,
  srcDir: './astro',
  cacheDir: './.build/cache',
  // `guide/a.html`: the addresses the site has always had, which GitHub Pages also answers without the ending.
  build: { format: 'file', inlineStylesheets: 'never' },
  // A script written into a page would need its hash in the policy.
  vite: { build: { assetsInlineLimit: 0 } },
  // Images are copied as they are: no image toolchain.
  image: { service: passthroughImageService() },
  // Prefetching depends on what is on screen, which would make the request budget depend on the window.
  prefetch: false,
  devToolbar: { enabled: false },
  markdown: { processor: unified(MARKDOWN) },
  integrations: [
    starlight({
      title: 'mirakl-bridge',
      description: 'Unofficial MCP server for Mirakl marketplaces. Not affiliated with Mirakl.',
      social: [{ icon: 'github', label: 'GitHub', href: GITHUB }],
      sidebar,
      customCss: ['./astro/styles.css'],
      components: {
        Banner: component('Banner'),
        Footer: component('Footer'),
        Head: component('Head'),
        MarkdownContent: component('MarkdownContent'),
        PageTitle: component('PageTitle'),
      },
      // A first line such as `// a.ts` stays in the block: code is shown as written.
      expressiveCode: { frames: { extractFileNameFromCode: false } },
      credits: false,
    }),
  ],
});
