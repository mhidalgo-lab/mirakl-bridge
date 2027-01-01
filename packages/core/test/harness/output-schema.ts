// SPDX-License-Identifier: Apache-2.0
// Compares a tool's `structuredContent` with the closed form of its output schema (ADR-0041): a field the schema does
// not name is a problem here, although clients must accept it. Used by `connect()` on every result of every test.
import { z } from 'zod';
import type { ToolDefinition } from '../../src/index.ts';

type Schema = {
  readonly type?: string | readonly string[];
  readonly properties?: Record<string, Schema>;
  readonly required?: readonly string[];
  readonly items?: Schema;
  readonly anyOf?: readonly Schema[];
  readonly additionalProperties?: Schema | boolean;
};

const schemas = new WeakMap<object, Schema>();
export function outputJsonSchema(def: Pick<ToolDefinition, 'outputSchema'>): Schema | undefined {
  const source = def.outputSchema;
  if (source === undefined) return undefined;
  let json = schemas.get(source);
  if (json === undefined) {
    json = z.toJSONSchema(source, { io: 'output' }) as Schema;
    schemas.set(source, json);
  }
  return json;
}

const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

function problems(value: unknown, schema: Schema, path: string): string[] {
  if (schema.anyOf !== undefined) {
    const each = schema.anyOf.map((s) => problems(value, s, path));
    return each.some((p) => p.length === 0) ? [] : (each.sort((a, b) => a.length - b.length)[0] ?? []);
  }
  const type = typeOf(value);
  if (schema.type !== undefined && ![schema.type].flat().includes(type))
    return [`${path}: ${type}, not ${[schema.type].flat().join(' or ')}`];
  if (Array.isArray(value)) {
    const items = schema.items;
    return items === undefined ? [] : value.flatMap((v) => problems(v, items, `${path}[]`));
  }
  if (type !== 'object') return [];
  const record = value as Record<string, unknown>;
  const missing = (schema.required ?? [])
    .filter((k) => record[k] === undefined)
    .map((k) => `${path}.${k}: missing`);
  const named = schema.properties ?? {};
  const rest = schema.additionalProperties;
  return [
    ...missing,
    ...Object.entries(record).flatMap(([k, v]) => {
      if (v === undefined) return []; // not in the JSON a client gets
      const known = Object.hasOwn(named, k) ? named[k] : undefined;
      if (known !== undefined) return problems(v, known, `${path}.${k}`);
      if (typeof rest === 'object' && Object.keys(rest).length > 0) return problems(v, rest, `${path}.${k}`);
      return [`${path}.${k}: not in the output schema`];
    }),
  ];
}

/** What the output schema does not say about this result; empty when it describes all of it. */
export function outputProblems(def: Pick<ToolDefinition, 'outputSchema'>, structured: unknown): string[] {
  const schema = outputJsonSchema(def);
  if (schema === undefined) return [];
  return [...new Set(problems(structured, schema, '$'))];
}

export function expectOutput(def: ToolDefinition | undefined, structured: unknown): void {
  if (def === undefined || structured === undefined) return;
  const found = outputProblems(def, structured);
  if (found.length > 0) throw new Error(`${def.name} does not match its output schema: ${found.join('; ')}`);
}
