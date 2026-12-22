// SPDX-License-Identifier: Apache-2.0
// MCP Apps views (ADR-0033): offered only when the operator turned them on and the client declared the extension;
// otherwise every byte the server sends is what it sends without them.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpHandler, InMemoryTransport } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import {
  buildMcpServer,
  CORE_TOOLS,
  READ_TOOLS,
  type ToolDefinition,
  UI_EXTENSION_ID,
  VIEW_MIME_TYPE,
  VIEWS,
} from '../src/index.ts';
import { FakeMirakl, testContext } from './harness/index.ts';

const NOW = Date.parse('2026-12-08T12:00:00Z');

type Era = 'legacy-session' | 'modern' | 'legacy-stateless';

const APPS = { extensions: { [UI_EXTENSION_ID]: { mimeTypes: [VIEW_MIME_TYPE] } } };
const VIEW_TOOLS = ['get_order', 'report_import_triage', 'report_shop_health'];

interface Options {
  readonly era: Era;
  readonly views: boolean;
  readonly capabilities?: object;
  readonly tools?: readonly ToolDefinition[];
}

/** A client on a server, recording every message the server sends. */
async function open({ era, views, capabilities = {}, tools = READ_TOOLS }: Options) {
  const wire: string[] = [];
  const fake = new FakeMirakl();
  const build = () =>
    buildMcpServer({
      tools,
      contextFor: () => testContext({ fetch: fake.fetch, now: NOW }),
      views,
      sessionful: era === 'legacy-session',
    });
  const client = new Client(
    { name: 'test', version: '0.0.0' },
    {
      capabilities,
      ...(era === 'modern' ? { versionNegotiation: { mode: 'auto' as const } } : {}),
    },
  );
  if (era === 'legacy-session') {
    const [c, s] = InMemoryTransport.createLinkedPair();
    const send = s.send.bind(s);
    s.send = (message, options) => {
      wire.push(JSON.stringify(message));
      return send(message, options);
    };
    await build().connect(s);
    await client.connect(c);
  } else {
    const handler = createMcpHandler(build);
    await client.connect(
      new StreamableHTTPClientTransport(new URL('http://127.0.0.1/mcp'), {
        fetch: async (input, init) => {
          const res = await handler.fetch(
            new Request(input instanceof Request ? input : String(input), init),
          );
          if (init?.method === 'POST') wire.push(await res.clone().text());
          return res;
        },
      }),
    );
  }
  return { client, wire };
}

/** Everything a client reads, as sent: request ids and envelope ids are random per call and are blanked. */
async function transcript(options: Options): Promise<string> {
  const { client, wire } = await open(options);
  await client.listTools();
  await client.listResources();
  await client.listResourceTemplates();
  await client.listPrompts();
  for (const { uri } of (await client.listResources()).resources)
    if (!uri.startsWith('ui://')) await client.readResource({ uri });
  await client.callTool({ name: 'get_order', arguments: { commercial_id: 'ORD-1001' } });
  await client.callTool({ name: 'report_import_triage', arguments: {} });
  for (const view of VIEWS) await client.readResource({ uri: view.uri }).catch(() => undefined);
  await client.close();
  return wire
    .join('\n')
    .replace(/[0-9a-f]{16,}/g, 'X')
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'X');
}

describe.each(['legacy-session', 'modern', 'legacy-stateless'] as const)('%s', (era) => {
  it.each([
    ['a client without the extension', {}],
    ['another extension', { extensions: { 'example/other': {} } }],
    ['the extension with no content type we serve', { extensions: { [UI_EXTENSION_ID]: {} } }],
    [
      'the extension with another content type',
      { extensions: { [UI_EXTENSION_ID]: { mimeTypes: ['text/html'] } } },
    ],
  ])('switch on, %s: every answer is byte for byte that of the switch off', async (_, capabilities) => {
    const off = await transcript({ era, views: false, capabilities });
    const on = await transcript({ era, views: true, capabilities });
    expect(on).toBe(off);
    // Reading a view by its address answers "not found", as for any unknown resource.
    expect(on).not.toMatch(/resourceUri|profile=mcp-app/);
  });

  it('switch off: a client with the extension gets nothing', async () => {
    const off = await transcript({ era, views: false, capabilities: APPS });
    expect(off).not.toMatch(/resourceUri|profile=mcp-app/);
  });
});

it('a stateless 2025-era request carries no capabilities, so it is never offered views', async () => {
  const off = await transcript({ era: 'legacy-stateless', views: false, capabilities: APPS });
  expect(await transcript({ era: 'legacy-stateless', views: true, capabilities: APPS })).toBe(off);
});

describe.each(['legacy-session', 'modern'] as const)('%s, offered', (era) => {
  const on = { era, views: true, capabilities: APPS } as const;

  it('links exactly the three tools to their view and changes nothing else about any tool', async () => {
    const before = await (await open({ ...on, views: false })).client.listTools();
    const after = await (await open(on)).client.listTools();
    const linked: string[] = [];
    const stripped = after.tools.map((tool) => {
      const ui = tool._meta?.['ui'] as { resourceUri: string; visibility: string[] } | undefined;
      if (ui === undefined) return tool;
      linked.push(tool.name);
      expect(ui).toEqual({
        resourceUri: VIEWS.find((v) => v.tool === tool.name)?.uri,
        visibility: ['model'],
      });
      const { _meta, ...rest } = tool;
      return rest;
    });
    expect(linked.sort()).toEqual(VIEW_TOOLS);
    expect(stripped).toEqual(before.tools);
  });

  it('gives the same tool result with and without views', async () => {
    const call = async (views: boolean) => {
      const { client } = await open({ ...on, views });
      const r = await client.callTool({ name: 'report_shop_health', arguments: {} });
      return JSON.stringify([r.content, r.structuredContent]).replace(/[0-9a-f]{16}/g, 'X');
    };
    expect(await call(true)).toBe(await call(false));
  });

  it('lists and reads the views, after the reference resources, with no external origin', async () => {
    const { client } = await open(on);
    const before = await (await open({ ...on, views: false })).client.listResources();
    const { resources } = await client.listResources();
    expect(resources.slice(0, before.resources.length)).toEqual(before.resources);
    expect(resources.slice(before.resources.length).map((r) => r.uri)).toEqual(VIEWS.map((v) => v.uri));
    const csp = { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] };
    for (const view of VIEWS) {
      expect(resources.find((r) => r.uri === view.uri)?._meta).toEqual({
        ui: { csp, prefersBorder: true },
      });
      const { contents } = await client.readResource({ uri: view.uri });
      expect(contents).toEqual([
        {
          uri: view.uri,
          mimeType: 'text/html;profile=mcp-app',
          text: view.html,
          _meta: { ui: { csp, prefersBorder: true } },
        },
      ]);
    }
    await expect(client.readResource({ uri: 'ui://mirakl-bridge/nope' })).rejects.toThrow();
  });

  it('sends the added results with the same protocol fields as the others', async () => {
    const { client, wire } = await open(on);
    await client.readResource({ uri: VIEWS[0]?.uri as string });
    await client.readResource({ uri: 'mirakl-bridge://reference/roles' });
    const [view, reference] = wire.slice(-2).map((m) => {
      const data = m.split('\n').find((l) => l.startsWith('data: '));
      const { result } = JSON.parse(data === undefined ? m : data.slice(6)) as { result: object };
      return Object.keys(result).sort();
    });
    expect(view).toEqual(reference);
  });

  it('has no view for a tool the caller is not offered', async () => {
    const { client } = await open({ ...on, tools: CORE_TOOLS.filter((t) => t.name === 'get_order') });
    const uris = (await client.listResources()).resources.map((r) => r.uri);
    expect(uris.filter((u) => u.startsWith('ui://'))).toEqual(['ui://mirakl-bridge/order-timeline']);
    await expect(client.readResource({ uri: 'ui://mirakl-bridge/shop-health' })).rejects.toThrow();
  });
});

describe('the view documents', () => {
  const body = (html: string, tag: string) => html.split(`<${tag}>`)[1]?.split(`</${tag}>`)[0] ?? '';
  const sha = async (text: string) => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
  };

  it.each(VIEWS.map((v) => [v.name, v.html]))('%s allows only its own script and style', async (_, html) => {
    const policy = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1];
    expect(policy?.split('; ')).toEqual([
      "default-src 'none'",
      `script-src '${await sha(body(html, 'script'))}'`,
      `style-src '${await sha(body(html, 'style'))}'`,
      "connect-src 'none'",
      "img-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ]);
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html.match(/<style/g)).toHaveLength(1);
    // Nothing that loads, navigates, evaluates or parses markup.
    expect(html).not.toMatch(
      /https?:\/\/|url\(|@import|<(?:link|img|iframe|object|embed|form|a)[\s>]|\bsrc=|\bhref=/i,
    );
    expect(body(html, 'script')).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment|\beval\b|new Function|\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|window\.open|location|localStorage|indexedDB|tools\/call|ui\/open-link|ui\/message|update-model-context|resources\/read/,
    );
  });
});
