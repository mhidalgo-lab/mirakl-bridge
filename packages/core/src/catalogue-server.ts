// SPDX-License-Identifier: Apache-2.0
// The public tool catalogue (ADR-0032): an MCP server that only lists. It is built on the SDK's low-level `Server`
// with list handlers and nothing else, so there is no tool handler, tool context, connection, credential or budget
// that a request could reach. Its answers are the same for every deployment of one release: it takes no argument.
import { Server, type StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import type { z } from 'zod';
import { availablePrompts } from './prompts.ts';
import { resourcesFor } from './resources.ts';
import { advertisedSchema, DEFAULT_SERVER_INFO } from './server.ts';
import { annotationsFor, DEFAULT_GROUPS, type ToolDefinition } from './tool.ts';
import { CORE_TOOLS } from './tools/index.ts';

/** The requests the catalogue answers. A host refuses every other one before it gets here. */
export const CATALOGUE_METHODS: ReadonlySet<string> = new Set([
  'initialize',
  'server/discover',
  'ping',
  'tools/list',
  'prompts/list',
  'resources/list',
  'resources/templates/list',
]);

export const CATALOGUE_INSTRUCTIONS =
  "The public tool catalogue of mirakl-bridge (unofficial), a read-only bridge to Mirakl marketplaces. It only lists: no tool, prompt or resource can be called or read here. To use them, ask this server's administrator for a device token and connect to a workspace endpoint, /w/<workspace>/mcp. A workspace may offer fewer or more tools than this list.";

/**
 * What the catalogue lists: the read tools of the default groups, for both roles. Accounting and write tools are not
 * named: they are opt-in, so whether a deployment has them is a fact about that deployment.
 */
export function catalogueTools(): readonly ToolDefinition[] {
  // Filtered directly: registering would convert every input schema again on a cold isolate.
  return Object.freeze(CORE_TOOLS.filter((t) => t.kind === 'read' && DEFAULT_GROUPS.includes(t.group)));
}

/** The protocol requires a version. The release is not told to anonymous callers: it says which fixes are missing. */
export const CATALOGUE_VERSION = 'catalogue';

const HOUR_MS = 3_600_000;
const CACHE_HINT = Object.freeze({ ttlMs: HOUR_MS, cacheScope: 'public' as const });

interface Lists {
  readonly tools: unknown[];
  readonly prompts: unknown[];
  readonly resources: unknown[];
}

function buildLists(): Lists {
  const tools = catalogueTools();
  const names = tools.map((t) => t.name);
  return {
    tools: tools.map((def) => ({
      name: def.name,
      title: def.title,
      description: def.description,
      inputSchema: advertisedSchema(def.inputSchema as unknown as StandardSchemaWithJSON)[
        '~standard'
      ].jsonSchema.input({ target: 'draft-2020-12' }),
      annotations: annotationsFor(def),
    })),
    prompts: availablePrompts(names).map((prompt) => ({
      name: prompt.id,
      title: prompt.title,
      description: prompt.description,
      arguments: Object.entries(prompt.arguments.shape).map(([name, schema]) => {
        const field = schema as z.ZodType;
        return {
          name,
          ...(field.description === undefined ? {} : { description: field.description }),
          required: !field.safeParse(undefined).success,
        };
      }),
    })),
    resources: resourcesFor(tools).map((r) => ({
      uri: r.uri,
      name: r.id,
      title: r.title,
      description: r.description,
      mimeType: r.mimeType,
    })),
  };
}

/**
 * Returns a factory of catalogue servers, one per request (the SDK connects a server once). The lists are computed
 * on first use and reused: they hold definitions only.
 */
export function createCatalogueServerFactory(): () => Server {
  let lists: Lists | undefined;
  return () => {
    lists ??= buildLists();
    const { tools, prompts, resources } = lists;
    const server = new Server(
      { name: DEFAULT_SERVER_INFO.name, version: CATALOGUE_VERSION },
      {
        capabilities: {
          tools: { listChanged: false },
          prompts: { listChanged: false },
          resources: { listChanged: false },
        },
        instructions: CATALOGUE_INSTRUCTIONS,
        cacheHints: {
          'server/discover': CACHE_HINT,
          'tools/list': CACHE_HINT,
          'prompts/list': CACHE_HINT,
          'resources/list': CACHE_HINT,
          'resources/templates/list': CACHE_HINT,
        },
      },
    );
    server.setRequestHandler('tools/list', () => ({ tools: tools as never }));
    server.setRequestHandler('prompts/list', () => ({ prompts: prompts as never }));
    server.setRequestHandler('resources/list', () => ({ resources: resources as never }));
    server.setRequestHandler('resources/templates/list', () => ({ resourceTemplates: [] }));
    return server;
  };
}
