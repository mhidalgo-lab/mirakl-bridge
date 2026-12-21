// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { SHOP_SCOPES, TOOL_GROUPS, type ToolDefinition, type ToolGroup, type ToolKind } from './tool.ts';
import { EXPERIMENTAL_PREFIX } from './writes/common.ts';

const NAME_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

/** Input property names that look like secrets: secrets are never tool arguments (THREAT_MODEL T3). */
export const SECRET_FIELD_RE: RegExp =
  /token|api[_-]?key|apikey|password|passwd|secret|authorization|cookie|session|credential|private[_-]?key|signature/i;

export class RegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegistryError';
  }
}

export interface SelectOptions {
  /** Tool names granted to the caller; undefined: every registered tool of the groups. */
  readonly allowed?: Iterable<string>;
  /** Groups enabled for the caller; undefined: every group. */
  readonly groups?: Iterable<string>;
  /** The per-call upstream request budget: tools whose declared cost exceeds it are hidden. */
  readonly maxCost?: number;
  /** Roles of the configured connections; undefined: every role. A tool needs one of its roles here. */
  readonly roles?: Iterable<string>;
  /** The caller's grant has a shop allowlist: tools with shop scope `hidden` are not selected. */
  readonly shopScoped?: boolean;
  /**
   * Every write switch is on for this caller (ADR-0024): write tools may be selected (and still need the `writes`
   * group, the grant and a role). Default false: read tools only.
   */
  readonly writes?: boolean;
}

/** Every property name anywhere in a JSON Schema. */
export function collectPropertyNames(schema: unknown, out: Set<string> = new Set(), depth = 0): Set<string> {
  if (depth > 32 || schema === null || typeof schema !== 'object') return out;
  if (Array.isArray(schema)) {
    for (const s of schema) collectPropertyNames(s, out, depth + 1);
    return out;
  }
  const obj = schema as Record<string, unknown>;
  const props = obj['properties'];
  if (props && typeof props === 'object') {
    for (const [k, v] of Object.entries(props)) {
      out.add(k);
      collectPropertyNames(v, out, depth + 1);
    }
  }
  for (const key of ['items', 'prefixItems', 'additionalProperties', 'anyOf', 'oneOf', 'allOf', 'not']) {
    const v = obj[key];
    if (v && typeof v === 'object') collectPropertyNames(v, out, depth + 1);
  }
  for (const key of ['$defs', 'definitions']) {
    const v = obj[key];
    if (v && typeof v === 'object') for (const d of Object.values(v)) collectPropertyNames(d, out, depth + 1);
  }
  return out;
}

/** The JSON Schema (2020-12) clients see for a tool's input. */
export function inputJsonSchema(def: Pick<ToolDefinition, 'inputSchema'>): Record<string, unknown> {
  return z.toJSONSchema(def.inputSchema, { target: 'draft-2020-12', io: 'input' }) as Record<string, unknown>;
}

/**
 * The catalogue of tool definitions. Immutable after setup: it holds definitions only, never request data. Tools
 * not selected for a caller are not registered on that caller's MCP server, so they are neither listed nor callable.
 */
export class ToolRegistry {
  readonly #tools = new Map<string, ToolDefinition>();

  register(def: ToolDefinition): this {
    if (!NAME_RE.test(def.name) || def.name.length > 64) {
      throw new RegistryError(`Tool name "${def.name}" must be snake_case, at most 64 characters.`);
    }
    if (this.#tools.has(def.name)) throw new RegistryError(`Duplicate tool name "${def.name}".`);
    if (typeof def.title !== 'string' || def.title.trim() === '' || def.title.length > 40) {
      throw new RegistryError(`Tool "${def.name}" needs a title of at most 40 characters.`);
    }
    if (typeof def.description !== 'string' || def.description.trim().length < 20) {
      throw new RegistryError(`Tool "${def.name}" needs a real description (agents choose tools by it).`);
    }
    if (def.kind !== 'read' && def.kind !== 'write' && def.kind !== 'destructive') {
      throw new RegistryError(`Tool "${def.name}" has an unknown kind "${String(def.kind)}".`);
    }
    if (def.kind === 'read') {
      if (def.group === 'writes' || def.write !== undefined)
        throw new RegistryError(
          `Tool "${def.name}": a read tool has no write spec and is not in the writes group.`,
        );
    } else {
      this.#checkWrite(def);
    }
    if (!(TOOL_GROUPS as readonly string[]).includes(def.group)) {
      throw new RegistryError(`Tool "${def.name}" has an unknown group "${String(def.group)}".`);
    }
    if (
      !Array.isArray(def.roles) ||
      def.roles.length === 0 ||
      def.roles.some((r) => r !== 'operator' && r !== 'seller')
    ) {
      throw new RegistryError(`Tool "${def.name}" needs roles: operator, seller or both.`);
    }
    if (!(SHOP_SCOPES as readonly string[]).includes(def.shopScope)) {
      throw new RegistryError(
        `Tool "${def.name}" needs a shopScope: ${SHOP_SCOPES.join(', ')} (docs/dev/tool-conventions.md, "Shop scope").`,
      );
    }
    if (!Number.isInteger(def.cost) || def.cost < 0) {
      throw new RegistryError(
        `Tool "${def.name}" needs a cost: a non-negative integer of upstream requests.`,
      );
    }
    const secretLike = [...collectPropertyNames(inputJsonSchema(def))].filter((n) => SECRET_FIELD_RE.test(n));
    if (secretLike.length > 0) {
      throw new RegistryError(
        `Tool "${def.name}" input has secret-like field(s) ${secretLike.join(', ')}: secrets are never tool arguments.`,
      );
    }
    this.#tools.set(def.name, def as ToolDefinition);
    return this;
  }

  /** A write tool must come with the whole pipeline (ADR-0024); anything missing is refused at registration. */
  #checkWrite(def: ToolDefinition): void {
    const w = def.write;
    const fail = (what: string) => {
      throw new RegistryError(`Write tool "${def.name}": ${what} (ADR-0024).`);
    };
    if (def.group !== 'writes') fail('write tools belong to the writes group');
    if (w === undefined || typeof w.plan !== 'function') fail('needs a write spec with plan (preview)');
    if (w?.experimental !== true)
      fail('must be marked experimental until verified on a writable instance (P7-09)');
    if (!def.description.startsWith(EXPERIMENTAL_PREFIX))
      fail(`its description must start with "${EXPERIMENTAL_PREFIX}"`);
    if (!Number.isInteger(w?.planCost) || (w?.planCost ?? -1) < 0)
      fail('needs planCost, the reads plan makes');
    const readBack = w?.readBack === undefined ? 0 : (w.readBackCost ?? 1);
    if (def.cost !== (w?.planCost ?? 0) + 1 + readBack)
      fail('cost must be planCost + 1 (the write) + readBackCost');
    if (!('approval_id' in def.inputSchema.shape))
      fail('its input needs approval_id (writes/common.ts approvalIdArg)');
    if (def.reads !== undefined) fail('a write tool is not a composite');
  }

  get(name: string): ToolDefinition | undefined {
    return this.#tools.get(name);
  }

  list(): ToolDefinition[] {
    return [...this.#tools.values()];
  }

  /**
   * Tools for one caller: registered ∩ granted names ∩ enabled groups ∩ configured roles ∩ within budget ∩ not hidden
   * by a shop allowlist. Write tools only when `writes` is true (and the `writes` group is enabled).
   */
  select(options: SelectOptions = {}): ToolDefinition[] {
    const kinds: ReadonlySet<ToolKind> = new Set(
      options.writes === true ? ['read', 'write', 'destructive'] : ['read'],
    );
    const allowed = options.allowed === undefined ? undefined : new Set(options.allowed);
    const groups = options.groups === undefined ? undefined : new Set<string>(options.groups);
    const roles = options.roles === undefined ? undefined : new Set<string>(options.roles);
    return this.list().filter(
      (t) =>
        kinds.has(t.kind) &&
        (roles === undefined || t.roles.some((r) => roles.has(r))) &&
        (allowed === undefined || allowed.has(t.name)) &&
        (groups === undefined || groups.has(t.group as ToolGroup)) &&
        (options.maxCost === undefined || t.cost <= options.maxCost) &&
        !(options.shopScoped === true && t.shopScope === 'hidden'),
    );
  }

  /** Granted tools the budget hides (declared cost above it), sorted by name, for `whoami`. */
  hiddenByBudget(options: SelectOptions & { readonly maxCost: number }): ToolDefinition[] {
    const { maxCost, ...rest } = options;
    return this.select(rest)
      .filter((t) => t.cost > maxCost)
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}
