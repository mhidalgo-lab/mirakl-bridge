// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  ASSET_CACHE_CONTROL,
  ASSETS,
  assetHref,
  assetResponse,
  FLASH_MESSAGES,
  flashFromQuery,
  flashLocation,
  PANEL_CSP,
  panelHeaders,
} from '../src/index.ts';

describe('assets', () => {
  it('serves exactly the two published files, with immutable caching and nosniff', async () => {
    for (const [kind, asset] of Object.entries(ASSETS)) {
      expect(asset.file).toMatch(new RegExp(`^panel\\.[0-9a-f]{16}\\.${kind}$`));
      const res = assetResponse(assetHref(asset));
      expect(res?.status).toBe(200);
      expect(res?.headers.get('content-type')).toBe(asset.type);
      expect(res?.headers.get('cache-control')).toBe(ASSET_CACHE_CONTROL);
      expect(res?.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      expect(res?.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await res?.text()).toBe(asset.body);
    }
    expect(ASSETS.css.type).toBe('text/css; charset=utf-8');
    expect(ASSETS.js.type).toBe('text/javascript; charset=utf-8');
  });

  it('answers undefined for anything else: unknown names, traversal, encodings, other prefixes', () => {
    const css = assetHref(ASSETS.css);
    const bad = [
      '',
      '/',
      '/assets',
      '/assets/',
      '/assets/panel.css',
      '/assets/panel.0000000000000000.css',
      `${css}/`,
      `${css}?x=1`,
      `${css}%00`,
      `${css}.map`,
      `/assets/../assets/${ASSETS.css.file}`,
      `/assets/./${ASSETS.css.file}`,
      `/assets//${ASSETS.css.file}`,
      `/assets/%2e%2e/${ASSETS.css.file}`,
      `/assets/${ASSETS.css.file.replaceAll('.', '%2e')}`,
      `/ASSETS/${ASSETS.css.file}`,
      `/admin/assets/${ASSETS.css.file}`,
      '/assets/../../etc/passwd',
      '/assets/..%2f..%2fetc/passwd',
      '/assets/\\..\\x',
      '/__proto__',
      '/constructor',
      'assets/x',
    ];
    for (const p of bad) expect(assetResponse(p), p).toBeUndefined();
  });

  it('the stylesheet and script are first-party, self-contained and free of inline-only patterns', () => {
    expect(ASSETS.css.body).not.toMatch(/@import|url\(\s*['"]?https?:|url\(\s*['"]?\/\//i);
    expect(ASSETS.js.body).not.toMatch(/\beval\s*\(|new Function|innerHTML|document\.write|https?:\/\//);
    expect(ASSETS.css.body.length).toBeGreaterThan(1000);
  });
});

describe('headers', () => {
  it('PANEL_CSP is exactly the contract and has no unsafe sources', () => {
    expect(PANEL_CSP).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    expect(PANEL_CSP).not.toMatch(/unsafe|nonce|https?:|\*/);
  });

  it('panelHeaders sets the page headers and returns a fresh object', () => {
    const h = panelHeaders();
    expect(h['Content-Security-Policy']).toBe(PANEL_CSP);
    expect(h['Cache-Control']).toBe('no-store');
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(h['X-Frame-Options']).toBe('DENY');
    expect(h['Permissions-Policy']).toContain('camera=()');
    expect(h['Cross-Origin-Opener-Policy']).toBe('same-origin');
    expect(h['Cross-Origin-Embedder-Policy']).toBe('require-corp');
    expect(h['Cross-Origin-Resource-Policy']).toBe('same-origin');
    // Not `no-referrer`: that makes browsers send `Origin: null` on form posts (see headers.ts).
    expect(h['Referrer-Policy']).toBe('same-origin');
    h['Cache-Control'] = 'x';
    expect(panelHeaders()['Cache-Control']).toBe('no-store');
  });
});

describe('flash', () => {
  it('maps a known code to its fixed message and nothing else', () => {
    for (const [code, message] of Object.entries(FLASH_MESSAGES))
      expect(flashFromQuery(code)).toEqual(message);
    for (const bad of [
      undefined,
      null,
      '',
      'nope',
      '<script>',
      'constructor',
      '__proto__',
      'toString',
      'saved ',
    ])
      expect(flashFromQuery(bad), String(bad)).toBeNull();
  });

  it('builds the redirect with the code encoded and existing query kept', () => {
    expect(flashLocation('/admin/users', 'saved')).toBe('/admin/users?flash=saved');
    expect(flashLocation('/admin/users?q=a%26b&flash=old', 'deleted')).toBe(
      '/admin/users?q=a%26b&flash=deleted',
    );
    expect(() => flashLocation('https://evil.example/', 'saved')).toThrow();
    expect(() => flashLocation('//evil.example', 'saved')).toThrow();
  });
});
