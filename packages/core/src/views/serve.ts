// SPDX-License-Identifier: Apache-2.0
// Offers the views (ADR-0033) to a client that declared the MCP Apps extension, on a server whose operator turned them
// on. Installed as middleware around three list and read methods: a request from any other client goes through
// untouched, so its answers are those of a server without views.
import type { ClientCapabilities, McpServer, ServerContext } from '@modelcontextprotocol/server';
import { VIEW_MIME_TYPE, VIEW_RESOURCE_META, VIEWS, type View } from './documents.ts';

export const UI_EXTENSION_ID = 'io.modelcontextprotocol/ui';

/** Whether these capabilities declare MCP Apps with the HTML content type of the views. */
export function declaresViews(capabilities: ClientCapabilities | undefined): boolean {
  const extensions = (capabilities as { extensions?: Record<string, unknown> } | undefined)?.extensions;
  const ui = extensions?.[UI_EXTENSION_ID] as { mimeTypes?: unknown } | undefined;
  return Array.isArray(ui?.mimeTypes) && ui.mimeTypes.includes(VIEW_MIME_TYPE);
}

export interface InstallViewsOptions {
  /** The tools this caller is offered: a view exists only for one of them. */
  readonly granted: readonly string[];
  /** Which methods this server instance answers (its registered parts). */
  readonly tools: boolean;
  readonly resources: boolean;
  /** The capabilities the current request's client declared. */
  readonly capabilitiesOf: (sdk: ServerContext) => ClientCapabilities | undefined;
}

export function installViews(server: McpServer, options: InstallViewsOptions): void {
  const views = VIEWS.filter((v) => options.granted.includes(v.tool));
  if (views.length === 0) return;
  const offered = (sdk: ServerContext): boolean => declaresViews(options.capabilitiesOf(sdk));
  const byTool = new Map(views.map((v) => [v.tool, v]));

  if (options.tools) {
    server.server.use('tools/list', async (request, sdk, next) => {
      const result = await next(request, sdk);
      if (!offered(sdk as ServerContext)) return result;
      const listed = (result as { tools: Array<{ name: string; _meta?: Record<string, unknown> }> }).tools;
      return {
        ...result,
        tools: listed.map((tool) => {
          const view = byTool.get(tool.name);
          if (view === undefined) return tool;
          // visibility "model": the host refuses a call of this tool that a view makes. Ours make none.
          return { ...tool, _meta: { ...tool._meta, ui: { resourceUri: view.uri, visibility: ['model'] } } };
        }),
      };
    });
  }
  if (!options.resources) return;
  const listing = (v: View) => ({
    uri: v.uri,
    name: v.name,
    title: v.title,
    description: v.description,
    mimeType: VIEW_MIME_TYPE,
    _meta: VIEW_RESOURCE_META,
  });
  server.server.use('resources/list', async (request, sdk, next) => {
    const result = await next(request, sdk);
    if (!offered(sdk as ServerContext)) return result;
    const listed = (result as { resources: unknown[] }).resources;
    return { ...result, resources: [...listed, ...views.map(listing)] };
  });
  server.server.use('resources/read', async (request, sdk, next) => {
    const uri = (request as { params?: { uri?: unknown } }).params?.uri;
    const view = views.find((v) => v.uri === uri);
    // Anything else, and any client without the extension, gets what a server without views answers.
    if (view === undefined || !offered(sdk as ServerContext)) return next(request, sdk);
    return {
      contents: [{ uri: view.uri, mimeType: VIEW_MIME_TYPE, text: view.html, _meta: VIEW_RESOURCE_META }],
    };
  });
}
