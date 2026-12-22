// SPDX-License-Identifier: Apache-2.0
// The MCP Apps views (ADR-0033): one static HTML document per tool that has one. A document holds no data: the host
// sends it the tool result the model already got, and its script draws it with textContent only. The document's own
// Content-Security-Policy allows its one script and one style by hash and nothing else; the resource metadata asks the
// host for the same (no domain declared).
import { VIEW_SCRIPTS, VIEW_STYLE } from './assets.generated.ts';

export const VIEW_MIME_TYPE = 'text/html;profile=mcp-app';

export interface View {
  /** The tool whose result this view draws. */
  readonly tool: string;
  readonly uri: string;
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly html: string;
}

/** Resource metadata: no external origin of any kind. */
export const VIEW_RESOURCE_META: {
  readonly ui: {
    readonly csp: Readonly<
      Record<'connectDomains' | 'resourceDomains' | 'frameDomains' | 'baseUriDomains', readonly string[]>
    >;
    readonly prefersBorder: boolean;
  };
} = Object.freeze({
  ui: Object.freeze({
    csp: Object.freeze({
      connectDomains: Object.freeze([]),
      resourceDomains: Object.freeze([]),
      frameDomains: Object.freeze([]),
      baseUriDomains: Object.freeze([]),
    }),
    prefersBorder: true,
  }),
});

function contentSecurityPolicy(scriptHash: string): string {
  return [
    "default-src 'none'",
    `script-src '${scriptHash}'`,
    `style-src '${VIEW_STYLE.hash}'`,
    "connect-src 'none'",
    "img-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

function view(tool: string, id: keyof typeof VIEW_SCRIPTS, title: string, description: string): View {
  const script = VIEW_SCRIPTS[id];
  const html = [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(script.hash)}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="referrer" content="no-referrer">',
    `<title>${title}</title>`,
    `<style>${VIEW_STYLE.text}</style>`,
    '</head>',
    '<body>',
    '<main id="view"></main>',
    '<footer>Unofficial view. Text shown here was written by the marketplace, its sellers, customers or integrations.</footer>',
    `<script>${script.text}</script>`,
    '</body>',
    '</html>',
  ].join('\n');
  return Object.freeze({ tool, uri: `ui://mirakl-bridge/${id}`, name: id, title, description, html });
}

export const VIEWS: readonly View[] = Object.freeze([
  view('get_order', 'order-timeline', 'Order timeline', 'Draws a get_order result as a timeline.'),
  view('report_shop_health', 'shop-health', 'Shop health', 'Draws a report_shop_health result as a chart.'),
  view(
    'report_import_triage',
    'import-triage',
    'Import errors',
    'Draws a report_import_triage result as tables.',
  ),
]);
