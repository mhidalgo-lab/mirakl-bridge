// SPDX-License-Identifier: Apache-2.0
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import {
  buildMcpServer,
  type Connection,
  type FetchLike,
  type Limits,
  READ_TOOLS,
  type ToolContext,
  type ToolDefinition,
} from '../src/index.ts';
import { FakeMirakl, testContext } from './harness/index.ts';
import { expectOutput } from './harness/output-schema.ts';

export interface Connected {
  readonly client: Client;
  readonly fake: FakeMirakl;
  /** Contexts handed to tool calls, newest last. */
  readonly contexts: ToolContext[];
  call(name: string, args?: Record<string, unknown>): Promise<CallResult>;
}

export interface CallResult {
  readonly isError: boolean;
  readonly text: string;
  readonly structured: Record<string, unknown> | undefined;
  readonly meta: Record<string, unknown> | undefined;
}

export interface ConnectOptions {
  /** A fixed clock (epoch ms) for tools that depend on the time. Default: the real clock. */
  readonly now?: number;
  /** The tools served (and so granted to composites). Default: every read tool (write tools need a write pipeline). */
  readonly tools?: readonly ToolDefinition[];
  readonly limits?: Partial<Limits>;
  /** Requests one call may have in flight (default 3, as the harness context). */
  readonly concurrency?: number;
  /** What the server fetches with; default: the fake. */
  readonly fetch?: FetchLike;
  /** Shared services put over the harness ones (a gate, a query cache). */
  readonly services?: Partial<ToolContext['services']>;
  /** `MB_OUTPUT_SCHEMAS`: the SDK client then checks each result against the schema it was sent. */
  readonly outputSchemas?: boolean;
}

export async function connect(
  fake: FakeMirakl = new FakeMirakl(),
  connections?: readonly Connection[],
  options: ConnectOptions = {},
): Promise<Connected> {
  const contexts: ToolContext[] = [];
  const tools = options.tools ?? READ_TOOLS;
  const server = buildMcpServer({
    tools,
    ...(options.outputSchemas === undefined ? {} : { outputSchemas: options.outputSchemas }),
    contextFor: () => {
      const base = testContext({
        fetch: options.fetch ?? fake.fetch,
        ...(connections === undefined ? {} : { connections }),
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.limits === undefined ? {} : { limits: options.limits }),
      });
      const ctx = {
        ...base,
        services: {
          ...base.services,
          ...(options.concurrency === undefined ? {} : { callConcurrency: options.concurrency }),
          ...options.services,
        },
      };
      contexts.push(ctx);
      return ctx;
    },
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientSide);
  return {
    client,
    fake,
    contexts,
    async call(name, args = {}) {
      const r = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: Array<{ type: string; text?: string }>;
        structuredContent?: Record<string, unknown>;
        _meta?: Record<string, unknown>;
      };
      if (r.isError !== true)
        expectOutput(
          tools.find((t) => t.name === name),
          r.structuredContent,
        );
      return {
        isError: r.isError === true,
        text: r.content.map((c) => c.text ?? '').join('\n'),
        structured: r.structuredContent,
        meta: r._meta,
      };
    },
  };
}
