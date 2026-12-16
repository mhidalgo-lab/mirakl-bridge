// SPDX-License-Identifier: Apache-2.0
/** @jsxImportSource hono/jsx */
import type { JSX } from 'hono/jsx/jsx-runtime';
import { renderPage } from '../src/index.ts';

export const HOSTILE = `<script>alert(1)</script>"'><img src=x onerror=alert(2)>`;

export const html = (node: JSX.Element): string => renderPage(node);

/** The constraints of the panel CSP, as assertions on rendered markup. */
export function expectNoInline(markup: string): void {
  // Real tags only: text and attribute values are escaped, so a `<` in the markup always starts a tag.
  for (const tag of markup.match(/<[a-zA-Z][^>]*>/g) ?? []) {
    const name = /^<([a-zA-Z0-9]+)/.exec(tag)?.[1]?.toLowerCase() ?? '';
    if (['style', 'iframe', 'object', 'embed', 'base', 'frame'].includes(name)) throw new Error(`<${name}>`);
    if (name === 'script' && !/\ssrc="\/assets\//.test(tag)) throw new Error('inline <script>');
    const attrs = tag.replace(/"[^"]*"/g, '""');
    if (/\sstyle[\s=>]/i.test(attrs)) throw new Error('style attribute');
    if (/\son[a-z]+[\s=>]/i.test(attrs)) throw new Error('event handler attribute');
  }
  if (/<script[^>]*>[^<]/i.test(markup)) throw new Error('script with a body');
  if (
    /<\/?script[^>]*>\s*<\/script>/i.test(markup.replace(/<script [^>]*src="[^"]*"[^>]*><\/script>/g, ''))
  ) {
    throw new Error('empty inline script');
  }
  if (/(?:href|src|action|formaction)="\s*javascript:/i.test(markup)) throw new Error('javascript: URL');
}
