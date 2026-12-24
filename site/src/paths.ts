// SPDX-License-Identifier: Apache-2.0
// Where things are. The base path is that of the GitHub Pages project site.
import { fileURLToPath } from 'node:url';

export const REPO: string = fileURLToPath(new URL('../../', import.meta.url));
export const SITE: string = fileURLToPath(new URL('../', import.meta.url));
/** Generated Markdown and the navigation: build output, gitignored. */
export const STAGE: string = fileURLToPath(new URL('../astro/content/docs/', import.meta.url));
export const NAV: string = fileURLToPath(new URL('../.build/nav.json', import.meta.url));
export const DIST: string = fileURLToPath(new URL('../dist/', import.meta.url));

export const BASE = '/mirakl-bridge/';
export const GITHUB = 'https://github.com/mhidalgo-lab/mirakl-bridge';
