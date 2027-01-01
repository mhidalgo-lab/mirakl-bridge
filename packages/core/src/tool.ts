// SPDX-License-Identifier: Apache-2.0
import type { ToolAnnotations } from '@modelcontextprotocol/server';
import type { z } from 'zod';
import type { ToolContext } from './context.ts';
import type { Role } from './mirakl/connection.ts';
import { writeOutput } from './tools/output-schemas.ts';
import { refuseUnshown } from './writes/common.ts';
import type { WriteSpec } from './writes/types.ts';

/**
 * Tool classification (docs/dev/tool-conventions.md). `write` and `destructive` tools change the marketplace: they
 * exist only in the `writes` group, with a `write` spec, and run through the write runner (ADR-0024).
 */
export type ToolKind = 'read' | 'write' | 'destructive';

/**
 * Catalogue groups. `writes` holds the write tools of ADR-0024, served only when every write switch is on (never
 * through group lists). `accounting` is off unless a connection opts in (ADR-0017); `reports` holds composite tools
 * that read through other tools' operations.
 */
export const TOOL_GROUPS = [
  'core',
  'orders',
  'offers',
  'shops',
  'catalog',
  'imports',
  'diagnostics',
  'messages',
  'reports',
  'accounting',
  'writes',
] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

/**
 * Groups served unless configuration turns them off. `writes` is added only when the write switches are on
 * (ADR-0024); `accounting` only when a connection opts in to accounting data (ADR-0017).
 */
export const DEFAULT_GROUPS: readonly ToolGroup[] = Object.freeze([
  'core',
  'orders',
  'offers',
  'shops',
  'catalog',
  'imports',
  'diagnostics',
  'messages',
  'reports',
]);

/**
 * How a tool honours a shop allowlist (ADR-0018; docs/dev/tool-conventions.md, "Shop scope"):
 * - `filter`: its shop arguments are narrowed to the allowlist, other shops are refused before any request;
 * - `check`: a single record whose shop is verified after the response; a mismatch or a missing shop answers "not found";
 * - `global`: marketplace reference data, the same for every shop;
 * - `hidden`: cannot be narrowed by shop, so it is not offered to a grant with an allowlist.
 */
export const SHOP_SCOPES = ['filter', 'check', 'global', 'hidden'] as const;
export type ShopScope = (typeof SHOP_SCOPES)[number];

export type InputSchema = z.ZodObject<z.ZodRawShape>;
export type OutputSchema = z.ZodType<Record<string, unknown>>;

/** What a handler returns; the server turns it into an MCP `CallToolResult`. */
export interface ToolOutput<O = unknown> {
  /** Summary and data blocks; upstream text inside them is enveloped by `shapeResult`. */
  readonly text: string;
  /** Structured result (`structuredContent`). */
  readonly structured?: O;
  /** `_meta["mirakl-bridge/result"]`. */
  readonly meta?: Record<string, unknown>;
}

export interface ToolDefinition<I extends InputSchema = InputSchema, O = unknown> {
  /** `snake_case`, unique, stable: renaming a released tool is a breaking change. */
  readonly name: string;
  readonly title: string;
  /** Written for agents (tool conventions, "Descriptions"). */
  readonly description: string;
  readonly kind: ToolKind;
  readonly group: ToolGroup;
  /** The credential roles the tool works with (ADR-0006). A tool is offered when a configured connection has one. */
  readonly roles: readonly Role[];
  /** How the tool honours a shop allowlist. Required: the registry refuses a tool without one. */
  readonly shopScope: ShopScope;
  /** Worst-case upstream requests per call, retries excluded (each retry spends the call budget too). */
  readonly cost: number;
  /**
   * Composite tools (group `reports`) only: the tools whose data they read. A composite reads a part only when the
   * caller holds that tool (`ctx.grantedTools`, see `mayRead` in tools/common.ts); otherwise it skips the part and says
   * so. It never forwards upstream text from those parts outside the envelope (P6-17).
   */
  readonly reads?: readonly string[];
  readonly inputSchema: I;
  /** The shape of `structured`: open (extra properties allowed), part of the public contract, not sent to clients (ADR-0041). */
  readonly outputSchema?: OutputSchema;
  readonly handler: (input: z.infer<I>, ctx: ToolContext) => Promise<ToolOutput<O>>;
  /**
   * Write tools only (kind `write` or `destructive`, group `writes`): how the change is planned and previewed. The
   * server runs such a tool through the write runner, never through `handler` (ADR-0024).
   */
  readonly write?: WriteSpec<z.infer<I>>;
}

/** Identity helper that keeps input types inferred at the definition site. */
export function defineTool<I extends InputSchema, O = unknown>(
  def: ToolDefinition<I, O>,
): ToolDefinition<I, O> {
  return def;
}

/**
 * MCP annotations derived from the kind, never written by hand. Every tool reaches Mirakl, so `openWorldHint` is true.
 * Annotations are hints most clients ignore: safety never depends on them.
 */
export function annotationsFor(def: Pick<ToolDefinition, 'kind' | 'title'>): ToolAnnotations {
  return {
    title: def.title,
    readOnlyHint: def.kind === 'read',
    destructiveHint: def.kind === 'destructive',
    idempotentHint: def.kind === 'read',
    openWorldHint: true,
  };
}

/**
 * Defines a write tool (ADR-0024): kind `write` or `destructive`, group `writes`, a `write` spec. Its `handler` only
 * refuses: the server runs write tools through the write runner, which plans, asks a person, and sends once.
 */
export function defineWriteTool<I extends InputSchema>(
  def: Omit<ToolDefinition<I>, 'handler' | 'group' | 'write' | 'outputSchema'> & {
    readonly kind: 'write' | 'destructive';
    readonly write: WriteSpec<z.infer<I>>;
  },
): ToolDefinition<I> {
  return {
    ...def,
    // Every string argument, whatever the tool declares, must reach the approval as it will be sent.
    inputSchema: def.inputSchema.superRefine((args, ctx) => refuseUnshown(args, ctx)) as I,
    outputSchema: writeOutput,
    group: 'writes',
    handler: async () => {
      throw new Error(`${def.name} is a write tool: it runs through the write runner only.`);
    },
  };
}
