// SPDX-License-Identifier: Apache-2.0
// The content and the navigation are written by src/content.ts before VitePress runs (docs/dev/site.md). No setting
// here may make the browser fetch from another origin, and themeConfig holds no functions (the CSP forbids eval).
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitepress';
import type { Manifest } from '../src/content.ts';
import { BASE, NAV } from '../src/paths.ts';
import { MARKDOWN } from '../src/render.ts';

const { version, sidebar } = JSON.parse(readFileSync(NAV, 'utf8')) as Manifest;

export default defineConfig({
  title: 'mirakl-bridge',
  description: 'Unofficial MCP server for Mirakl marketplaces. Not affiliated with Mirakl.',
  lang: 'en-US',
  base: BASE,
  srcDir: '.build/content',
  outDir: 'dist',
  cacheDir: '.build/cache',
  // Prefetching depends on what is on screen, which would make the request budget depend on the window.
  router: { prefetchLinks: false },
  markdown: MARKDOWN,
  themeConfig: {
    siteTitle: `mirakl-bridge ${version}`,
    nav: [
      { text: 'Guides', link: '/guide/', activeMatch: '^/guide/' },
      { text: 'Tools', link: '/tools/', activeMatch: '^/tools/' },
      { text: 'Command line', link: '/cli/', activeMatch: '^/cli/' },
      { text: 'Security', link: '/security/', activeMatch: '^/security/' },
      { text: 'GitHub', link: 'https://github.com/mhidalgo-lab/mirakl-bridge' },
    ],
    sidebar,
    outline: { level: [2, 3] },
    search: { provider: 'local' },
    footer: {
      message: 'Unofficial: not affiliated with, endorsed by or supported by Mirakl. Apache-2.0.',
      copyright: `Documents version ${version}.`,
    },
  },
});
