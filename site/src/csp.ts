// SPDX-License-Identifier: Apache-2.0
// GitHub Pages sends no headers of ours, so every built page carries its policy in a meta element. The inline scripts
// VitePress emits are allowed by their hashes; no other inline script runs.
import { createHash } from 'node:crypto';

/** Styles need 'unsafe-inline': the highlighter and the theme write style attributes. */
export function policy(scriptHashes: readonly string[]): string {
  return [
    "default-src 'none'",
    ["script-src 'self'", ...scriptHashes].join(' '),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

/**
 * The inline scripts of the pinned VitePress, by id and hash. An id alone would not do: a script a page brought in
 * could carry it. A new VitePress changes a hash and fails the build: read the script, then update it here.
 */
export const KNOWN_SCRIPTS: Readonly<Record<string, string>> = {
  'check-dark-mode': "'sha256-CUFLjg0/PrsMf8xbok429Fq66aDGe3lUN/QY4rcXnT8='",
  'check-mac-os': "'sha256-ng8W1FnGVqbzCCV1hV2EGXSMN/WlYnkoQZy8x1kkcsM='",
};

export const hashOf = (body: string): string =>
  `'sha256-${createHash('sha256').update(body).digest('base64')}'`;

/** The hashes of the page's inline scripts. Any script that is not one of the known two is an error. */
export function inlineScriptHashes(
  html: string,
  known: Readonly<Record<string, string>> = KNOWN_SCRIPTS,
): string[] {
  const hashes: string[] = [];
  for (const [, attributes = '', body = ''] of html.matchAll(
    /<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi,
  )) {
    if (/\ssrc\s*=/i.test(attributes) && body === '') continue;
    const id = /\sid="([^"]*)"/.exec(attributes)?.[1] ?? '';
    const hash = hashOf(body);
    if (known[id] !== hash)
      throw new Error(`an inline script that is not VitePress's (id "${id}", ${hash}): ${body.slice(0, 80)}`);
    hashes.push(hash);
  }
  return [...new Set(hashes)];
}

export function withPolicy(html: string, known: Readonly<Record<string, string>> = KNOWN_SCRIPTS): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy(inlineScriptHashes(html, known))}">`;
  // Before anything that loads or runs: a meta policy does not cover what came before it.
  const out = html.replace(/<meta charset="utf-8">/i, (charset) => `${charset}\n    ${meta}`);
  if (out === html) throw new Error('a page without <meta charset="utf-8">: nowhere to put the policy');
  return out;
}
