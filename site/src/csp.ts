// SPDX-License-Identifier: Apache-2.0
// GitHub Pages sends no headers of ours, so every built page carries its policy in a meta element. The inline scripts
// the theme emits are allowed by their hashes; no other inline script runs.
import { createHash } from 'node:crypto';

/**
 * Styles need 'unsafe-inline': the highlighter and the theme write style attributes. Scripts need
 * 'wasm-unsafe-eval': the search (Pagefind) is WebAssembly. It allows compiling WebAssembly, not `eval`.
 */
export function policy(scriptHashes: readonly string[]): string {
  return [
    "default-src 'none'",
    ["script-src 'self' 'wasm-unsafe-eval'", ...scriptHashes].join(' '),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

/**
 * The inline scripts of the pinned Starlight, by hash. A new Starlight changes a hash and fails the build: read the
 * script, then update it here.
 */
export const KNOWN_SCRIPTS: Readonly<Record<string, string>> = {
  // ThemeProvider.astro: sets the theme before the first paint.
  theme: "'sha256-CucRf0bf0xYD/oKdMuRRn1yhi9AJeUlkP4LSbkp47Ls='",
  // ThemeSelect.astro: shows the stored choice in the menu.
  'theme-select': "'sha256-yiTapURQAzVYqJIJXL03Gepg/022hHZUVvS4f8isCN8='",
  // Search.astro: the keyboard shortcut of the platform.
  'search-shortcut': "'sha256-f/zAUE74ucc3JYp4r4QQvkJofoQdkOIhHYK+jeZ6eko='",
  // SidebarPersister.astro: the open groups and the scroll position, from session storage.
  'sidebar-restore': "'sha256-wX2yOADeV+NMngflD5uYi3vl50SHC4sfM1EmylVjlX4='",
  'sidebar-scroll': "'sha256-7eCV4jtsr4t4knb3c4FCRPeu7GGZeOUGE3XvWix0XOQ='",
};

export const hashOf = (body: string): string =>
  `'sha256-${createHash('sha256').update(body).digest('base64')}'`;

/** The hashes of the page's inline scripts. Any script that is not one of the known ones is an error. */
export function inlineScriptHashes(
  html: string,
  known: Readonly<Record<string, string>> = KNOWN_SCRIPTS,
): string[] {
  const allowed = new Set(Object.values(known));
  const hashes: string[] = [];
  for (const [, attributes = '', body = ''] of html.matchAll(
    /<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi,
  )) {
    if (/\ssrc\s*=/i.test(attributes) && body === '') continue;
    const hash = hashOf(body);
    if (!allowed.has(hash))
      throw new Error(`an inline script that is not the theme's (${hash}): ${body.slice(0, 200)}`);
    hashes.push(hash);
  }
  return [...new Set(hashes)];
}

export function withPolicy(html: string, known: Readonly<Record<string, string>> = KNOWN_SCRIPTS): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy(inlineScriptHashes(html, known))}">`;
  // Before anything that loads or runs: a meta policy does not cover what came before it.
  const out = html.replace(/<meta charset="utf-8"\s*\/?>/i, (charset) => `${charset}\n    ${meta}`);
  if (out === html) throw new Error('a page without <meta charset="utf-8">: nowhere to put the policy');
  return out;
}
