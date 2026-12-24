// SPDX-License-Identifier: Apache-2.0
// The public contract of ADR-0035 as sorted text lines, built from the registries the product itself runs on. One line
// per promised thing, so a removal or a narrowing shows as a missing line. `contract.test.ts` compares the lines with
// docs/reference/contract.txt.
import { readdirSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import {
  CORE_TOOLS,
  DEFAULT_GROUPS,
  DEFAULT_LIMITS,
  ERROR_META_KEY,
  ErrorCode,
  HARD_LIMITS,
  inputJsonSchema,
  PROMPT_MANIFEST,
  RESOURCES,
  RESULT_META_KEY,
  TOOL_GROUPS,
  type ToolDefinition,
} from '../../../packages/core/src/index.ts';
import {
  FakeMirakl,
  operatorConnection,
  sellerConnection,
} from '../../../packages/core/test/harness/index.ts';
import { connect } from '../../../packages/core/test/helpers.ts';
import { CALLS, NOW } from '../../../packages/core/test/hostile-fixtures.ts';
import { BootstrapBody } from '../../../packages/http-app/src/admin/bootstrap-link.ts';
import { AdminCode } from '../../../packages/http-app/src/admin/errors.ts';
import { adminApi } from '../../../packages/http-app/src/admin/index.ts';
import * as adminSchemas from '../../../packages/http-app/src/admin/schemas.ts';
import {
  CONFIG_FILE_SCHEMA,
  CONFIG_FILE_VERSION,
} from '../../../packages/http-app/src/config-transfer/format.ts';
import { MIGRATIONS } from '../../../packages/storage/src/index.ts';
import { WORKER_ENV_KEYS } from '../../worker/src/env.ts';
import { type FlagSpec, GLOBAL_FLAGS } from '../src/admin/args.ts';
import { COMMANDS } from '../src/admin/commands.ts';
import { LOCAL_COMMAND_FLAGS } from '../src/admin/local-flags.ts';
import { DOCTOR_FLAGS } from '../src/checks/command.ts';
import { CONNECTION_KEYS, ENV_KEYS, FILE_KEYS, OAUTH_KEYS } from '../src/config.ts';
import { KEYCHAIN_VERBS, STORE_FLAGS } from '../src/keychain/command.ts';
import { KINDS } from '../src/keychain/keychain.ts';
import { COMMAND_ALIASES, COMMAND_NAMES } from '../src/main.ts';
import { ADMIN_ENV_KEYS, SERVE_ENV_KEYS } from '../src/serve/env.ts';
import { CLIENTS } from '../src/snippets.ts';

const root = new URL('../../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');

type Schema = Record<string, unknown>;

/** Keywords that limit what a caller may send; wording (`description`, `title`, `examples`) is not part of it. */
const LIMITS = [
  'const',
  'format',
  'pattern',
  'minimum',
  'exclusiveMinimum',
  'maximum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'additionalProperties',
] as const;

/** One line per property, required name and allowed value of a JSON Schema, at every depth. */
export function schemaLines(prefix: string, schema: Schema, path = ''): string[] {
  const at = path === '' ? '.' : path;
  const out: string[] = [];
  const limits = LIMITS.filter((k) => schema[k] !== undefined && typeof schema[k] !== 'object').map(
    (k) => `${k}=${JSON.stringify(schema[k])}`,
  );
  // A changed default changes what a caller gets, so it is part of the line.
  if (schema['default'] !== undefined) limits.push(`default=${JSON.stringify(schema['default'])}`);
  out.push([`${prefix} field ${at} type=${String(schema['type'] ?? 'any')}`, ...limits].join(' '));
  for (const value of (schema['enum'] ?? []) as unknown[])
    out.push(`${prefix} field ${at} value ${JSON.stringify(value)}`);
  for (const name of (schema['required'] ?? []) as string[])
    out.push(`${prefix} field ${at} requires ${name}`);
  for (const [name, child] of Object.entries((schema['properties'] ?? {}) as Record<string, Schema>))
    out.push(...schemaLines(prefix, child, path === '' ? name : `${path}.${name}`));
  if (typeof schema['items'] === 'object')
    out.push(...schemaLines(prefix, schema['items'] as Schema, `${path}[]`));
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const)
    for (const [i, child] of ((schema[key] ?? []) as Schema[]).entries())
      out.push(...schemaLines(prefix, child, `${at}|${key}${i}`));
  return out;
}

export function toolLines(tools: readonly ToolDefinition[]): string[] {
  return tools.flatMap((t) => {
    const prefix = `tool ${t.name}${t.kind === 'read' ? '' : ' (experimental)'}`;
    return [
      `${prefix} group=${t.group} kind=${t.kind}`,
      ...t.roles.map((r) => `${prefix} role ${r}`),
      ...schemaLines(prefix, inputJsonSchema(t)),
    ];
  });
}

/** Key paths of `structuredContent` with their JSON types, as the fixture calls of the hostile test produce them. */
const jsonType = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

function keyPaths(value: unknown, path: string, out: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) keyPaths(item, `${path}[]`, out);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    const next = path === '' ? key : `${path}.${key}`;
    out.add(`${next} type=${jsonType(child)}`);
    keyPaths(child, next, out);
  }
}

/**
 * The read tools are called with the clock fixed, once with the usual connections and once with customer data and
 * accounting on. Write tools are experimental and are not called.
 */
export async function outputLines(): Promise<string[]> {
  const calls: Array<[string, Record<string, unknown>]> = CALLS.map(([tool, args]) => [
    tool,
    // The one fixture argument that follows the real clock.
    'updated_from' in args && tool === 'list_offers'
      ? { updated_from: new Date(NOW - 86_400_000).toISOString() }
      : args,
  ]);
  calls.push(['list_accounting_documents', {}]);
  const open = { customerData: true, accounting: true };
  const lines = new Set<string>();
  for (const connections of [
    undefined,
    [
      { ...operatorConnection(), ...open },
      { ...sellerConnection(), ...open },
    ],
  ]) {
    // Once more with one row of output allowed, for the fields a cut result carries (`truncated`, ADR-0037).
    for (const [tool, args, limits] of calls.flatMap(([tool, args]) => [
      [tool, args, undefined] as const,
      [tool, args, { maxOutputRows: 1 }] as const,
    ])) {
      const t = await connect(new FakeMirakl(), connections, {
        now: NOW,
        ...(limits === undefined ? {} : { limits }),
      });
      const result = await t.call(tool, args);
      // Accounting documents are refused unless the connection opts in.
      if (result.isError && connections === undefined && tool === 'list_accounting_documents') continue;
      if (result.isError) throw new Error(`${tool} failed, so its output cannot be read: ${result.text}`);
      const paths = new Set<string>();
      keyPaths(result.structured, '', paths);
      for (const p of paths) lines.add(`tool ${tool} output ${p}`);
    }
  }
  return [...lines];
}

const flagLines = (command: string, spec: FlagSpec): string[] => [
  `cli ${command}`,
  ...Object.entries(spec).map(([flag, kind]) => `cli ${command} --${flag} ${kind}`),
];

function cliLines(): string[] {
  return [
    ...COMMAND_NAMES.map((c) => `cli ${c}`),
    ...Object.entries(COMMAND_ALIASES).map(([alias, c]) => `cli ${c} alias ${alias}`),
    ...flagLines('admin', GLOBAL_FLAGS),
    ...Object.entries(COMMANDS).flatMap(([name, c]) => flagLines(`admin ${name}`, c.flags)),
    ...Object.entries(LOCAL_COMMAND_FLAGS).flatMap(([name, spec]) => flagLines(`admin ${name}`, spec)),
    ...KEYCHAIN_VERBS.map((verb) => `cli keychain ${verb}`),
    ...flagLines('keychain store', STORE_FLAGS),
    ...KINDS.map((k) => `cli keychain store --kind value ${k}`),
    ...flagLines('doctor', DOCTOR_FLAGS),
    'cli config snippet --remote',
    ...CLIENTS.map((c) => `cli config snippet ${c}`),
  ];
}

function adminApiLines(): string[] {
  // Registering the routes reads one limit from the dependencies and nothing from the services.
  const app = adminApi({ config: { maxRequestBytes: 1 } } as never, {} as never);
  const schemas = Object.entries({ ...adminSchemas, BootstrapBody }).flatMap(([name, schema]) =>
    schema instanceof z.ZodType
      ? schemaLines(
          `admin-api request ${name}`,
          z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Schema,
        )
      : [],
  );
  return [...app.routes.map((r) => `admin-api route ${r.method} /admin/api/v1${r.path}`), ...schemas];
}

function pluginLines(): string[] {
  const dir = 'plugins/mirakl-bridge';
  const manifest = JSON.parse(read(`${dir}/.claude-plugin/plugin.json`)) as {
    name: string;
    userConfig: Record<string, { type: string; required?: boolean; sensitive?: boolean }>;
  };
  return [
    `plugin ${manifest.name}`,
    ...Object.entries(manifest.userConfig).map(
      ([key, c]) =>
        `plugin setting ${key} type=${c.type}${c.required ? ' required' : ''}${c.sensitive ? ' sensitive' : ''}`,
    ),
    ...readdirSync(new URL(`${dir}/commands`, root)).map((f) => `plugin command ${f.replace(/\.md$/, '')}`),
    ...readdirSync(new URL(`${dir}/skills`, root)).map((f) => `plugin skill ${f}`),
  ];
}

/** What the last stage of the Dockerfile fixes for people who run the image. */
function dockerLines(): string[] {
  const text = read('docker/Dockerfile').replace(/\\\r?\n\s*/g, ' ');
  const stage = text.slice(text.lastIndexOf('\nFROM '));
  return stage.split('\n').flatMap((line) => {
    const [word = '', ...rest] = line.trim().split(/\s+/);
    if (word === 'ENV') return rest.map((pair) => `docker env ${pair}`);
    if (!['USER', 'VOLUME', 'EXPOSE', 'ENTRYPOINT', 'CMD'].includes(word)) return [];
    // The HEALTHCHECK's own CMD is on its joined line, which starts with HEALTHCHECK.
    return [`docker ${word.toLowerCase()} ${rest.join(' ')}`];
  });
}

export async function contractLines(): Promise<string[]> {
  const env = (mode: string, keys: readonly string[]) => keys.map((k) => `env ${mode} ${k}`);
  const lines = [
    ...toolLines(CORE_TOOLS),
    ...(await outputLines()),
    ...TOOL_GROUPS.map((g) => `group ${g}${DEFAULT_GROUPS.includes(g) ? ' default' : ''}`),
    ...Object.values(ErrorCode).map((c) => `error ${c}`),
    ...Object.values(AdminCode).map((c) => `error admin-api ${c}`),
    `result-meta ${RESULT_META_KEY}`,
    `result-meta ${ERROR_META_KEY}`,
    ...Object.entries(DEFAULT_LIMITS).map(([k, v]) => `limit default ${k}=${v}`),
    ...Object.entries(HARD_LIMITS).map(([k, v]) => `limit maximum ${k}=${v}`),
    ...env('stdio', ENV_KEYS),
    ...env('serve', SERVE_ENV_KEYS),
    ...env('admin', ADMIN_ENV_KEYS),
    ...env('worker', WORKER_ENV_KEYS),
    ...cliLines(),
    ...PROMPT_MANIFEST.flatMap((p) => [
      `prompt ${p.id}`,
      ...schemaLines(`prompt ${p.id}`, z.toJSONSchema(p.arguments, { io: 'input' }) as Schema),
    ]),
    ...RESOURCES.map((r) => `resource ${r.uri}`),
    ...FILE_KEYS.map((k) => `config-file key ${k}`),
    ...CONNECTION_KEYS.map((k) => `config-file key connections.*.${k}`),
    ...OAUTH_KEYS.map((k) => `config-file key connections.*.oauth.${k}`),
    `export-format version ${CONFIG_FILE_VERSION}`,
    ...schemaLines(
      'export-format',
      z.toJSONSchema(CONFIG_FILE_SCHEMA, { io: 'input', unrepresentable: 'any' }) as Schema,
    ),
    ...MIGRATIONS.map((m) => `database migration ${m.version}`),
    ...adminApiLines(),
    ...pluginLines(),
    ...dockerLines(),
  ];
  return [...new Set(lines)].sort();
}

export function compareContract(recorded: readonly string[], current: readonly string[]) {
  const now = new Set(current);
  const before = new Set(recorded);
  return { removed: recorded.filter((l) => !now.has(l)), added: current.filter((l) => !before.has(l)) };
}

export function contractMessage({ removed, added }: ReturnType<typeof compareContract>): string {
  const show = (sign: string, lines: readonly string[]) => lines.map((l) => `  ${sign} ${l}`).join('\n');
  return [
    'The public contract differs from docs/reference/contract.txt (ADR-0035).',
    'A removed line, a changed line or a new "requires" line is a removal or a narrowing: it needs an ADR and a',
    'changeset. A pure addition needs a changeset. Then record it: UPDATE_CONTRACT=1 pnpm vitest run contract.test',
    removed.length === 0 ? '' : `Removed:\n${show('-', removed)}`,
    added.length === 0 ? '' : `Added:\n${show('+', added)}`,
  ]
    .filter(Boolean)
    .join('\n');
}
