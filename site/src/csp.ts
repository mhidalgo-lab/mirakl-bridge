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

export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  for (const [, attributes = '', body = ''] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/\bsrc=/.test(attributes) || body === '') continue;
    hashes.push(`'sha256-${createHash('sha256').update(body).digest('base64')}'`);
  }
  return [...new Set(hashes)];
}

export function withPolicy(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy(inlineScriptHashes(html))}">`;
  // Before anything that loads or runs: a meta policy does not cover what came before it.
  const out = html.replace(/<meta charset="utf-8">/i, (charset) => `${charset}\n    ${meta}`);
  if (out === html) throw new Error('a page without <meta charset="utf-8">: nowhere to put the policy');
  return out;
}
