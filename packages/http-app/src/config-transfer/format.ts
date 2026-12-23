// SPDX-License-Identifier: Apache-2.0
// The configuration file (ADR-0031): strict shape, hard caps and cross-references. Records refer to each other by name
// (instance name, credential name, workspace slug, a person's email), never by id, so a file fits any deployment.
// The field rules are the admin API's own. Messages name the place in the file and never a value of it.
import { MAX_QUOTA } from '@mirakl-bridge/storage';
import { z } from 'zod';
import { CredentialCreate, email, GrantCreate, InstanceCreate, WorkspaceCreate } from '../admin/schemas.ts';

export const CONFIG_FILE_FORMAT = 'mirakl-bridge-config';
export const CONFIG_FILE_VERSION = 1;
export const CONFIG_FILE_MAX_BYTES: number = 5 * 1024 * 1024;
export const CONFIG_FILE_MAX = Object.freeze({
  instances: 100,
  credentials: 500,
  workspaces: 500,
  grants: 5000,
});

const base64url = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/, { message: 'must be base64url' });
const sealed = z.strictObject({
  v: z.literal(1),
  kv: z.literal(1),
  dk: base64url(100),
  iv: base64url(20),
  ct: base64url(4000 * 4),
});

const quota = z.number().int().min(1).max(MAX_QUOTA);
/** Every figure is written: a file that leaves one out is refused, never read as "no limit". */
const allQuotas = <S extends z.ZodType>(value: S) =>
  z.strictObject({
    callsPerDay: value,
    callsPerMonth: value,
    upstreamPerDay: value,
    upstreamPerMonth: value,
  });

const instanceName = InstanceCreate.shape.name;
const credentialName = CredentialCreate.shape.name;
const slug = WorkspaceCreate.shape.slug;
const role = z.enum(['operator', 'seller']);

const instance = z.strictObject({
  name: instanceName,
  apiBase: InstanceCreate.shape.apiBase,
  tokenUrl: InstanceCreate.shape.tokenUrl,
});

const credential = z
  .strictObject({
    instance: instanceName,
    name: credentialName,
    role,
    authKind: z.enum(['api-key', 'bearer', 'oauth2']),
    clientId: CredentialCreate.shape.clientId,
    shopId: CredentialCreate.shape.shopId,
    secret: sealed.optional(),
  })
  .refine((c) => (c.authKind === 'oauth2') === (c.clientId !== undefined), {
    message: 'needs clientId exactly when authKind is oauth2',
  });

const workspace = z.strictObject({
  slug,
  name: WorkspaceCreate.shape.name,
  mode: z.enum(['stored', 'pass-through', 'personal']),
  instance: instanceName,
  credential: credentialName.optional(),
  role,
  groups: WorkspaceCreate.shape.groups,
  customerData: z.boolean(),
  accounting: z.boolean(),
  writes: z.boolean(),
  writesExperimental: z.boolean(),
  approvalPolicy: z.enum(['panel', 'client']),
  locale: WorkspaceCreate.shape.locale,
  quotas: allQuotas(z.union([quota, z.literal('unlimited')])),
});

const grant = z.strictObject({
  workspace: slug,
  email,
  groups: GrantCreate.shape.groups,
  customerData: z.boolean(),
  accounting: z.boolean(),
  writes: z.boolean(),
  /** Operator workspaces: `all` or the list, always written; nothing left out means every shop. */
  shopIds: z.union([z.literal('all'), GrantCreate.shape.shopIds.unwrap()]).optional(),
  /** `workspace`: the grant follows the workspace's figure. */
  quotas: allQuotas(z.union([quota, z.literal('unlimited'), z.literal('workspace')])),
});

/** The shape of the file: part of the public contract (ADR-0035). */
export const CONFIG_FILE_SCHEMA = z.strictObject({
  format: z.literal(CONFIG_FILE_FORMAT),
  version: z.literal(CONFIG_FILE_VERSION),
  createdAt: z.number().int().min(0),
  instances: z.array(instance).max(CONFIG_FILE_MAX.instances),
  credentials: z.array(credential).max(CONFIG_FILE_MAX.credentials),
  workspaces: z.array(workspace).max(CONFIG_FILE_MAX.workspaces),
  grants: z.array(grant).max(CONFIG_FILE_MAX.grants),
  // Present together when a passphrase protects the file; checked before this schema runs (`import.ts`).
  protection: z.unknown().optional(),
  mac: z.string().max(100).optional(),
});

export type ConfigDocument = z.output<typeof CONFIG_FILE_SCHEMA>;
export type FileCredential = ConfigDocument['credentials'][number];
export type FileWorkspace = ConfigDocument['workspaces'][number];
export type FileGrant = ConfigDocument['grants'][number];

/** A problem with a configuration file, its passphrase or what it asks for. The message is safe to print. */
export class ConfigFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigFileError';
  }
}

const KNOWN = new Set([
  ...Object.keys(CONFIG_FILE_SCHEMA.shape),
  ...Object.keys(instance.shape),
  ...Object.keys(credential.shape),
  ...Object.keys(workspace.shape),
  ...Object.keys(grant.shape),
  ...Object.keys(sealed.shape),
  'callsPerDay',
  'callsPerMonth',
  'upstreamPerDay',
  'upstreamPerMonth',
]);

/** `workspaces[3].groups`: only our own field names; anything else in a path comes from the file and is not repeated. */
function place(path: ReadonlyArray<PropertyKey>): string {
  let out = '';
  for (const part of path) {
    if (typeof part === 'number') out += `[${part}]`;
    else if (typeof part === 'string' && KNOWN.has(part)) out += out === '' ? part : `.${part}`;
    else break;
  }
  return out === '' ? 'the file' : out;
}

function duplicate(keys: readonly string[]): number {
  const seen = new Set<string>();
  return keys.findIndex((k) => seen.size === seen.add(k).size);
}

/** Shape, caps and references of a parsed file. Throws `ConfigFileError` on the first problem. */
export function parseConfigDocument(value: unknown): ConfigDocument {
  const result = CONFIG_FILE_SCHEMA.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const what =
      issue === undefined
        ? 'is not valid'
        : issue.code === 'unrecognized_keys'
          ? 'has unknown fields'
          : issue.message;
    throw new ConfigFileError(`Invalid configuration file: ${place(issue?.path ?? [])}: ${what}.`);
  }
  const doc = result.data;
  const bad = (where: string, what: string): never => {
    throw new ConfigFileError(`Invalid configuration file: ${where}: ${what}.`);
  };
  const unique = (list: string, keys: readonly string[]): void => {
    const at = duplicate(keys);
    if (at >= 0) bad(`${list}[${at}]`, 'appears twice');
  };
  // Names and slugs cannot hold a space, so it separates the parts of a key.
  unique(
    'instances',
    doc.instances.map((i) => i.name),
  );
  unique(
    'credentials',
    doc.credentials.map((c) => `${c.instance} ${c.name}`),
  );
  unique(
    'workspaces',
    doc.workspaces.map((w) => w.slug),
  );
  unique(
    'grants',
    doc.grants.map((g) => `${g.workspace} ${g.email}`),
  );
  const instances = new Set(doc.instances.map((i) => i.name));
  const credentials = new Map(doc.credentials.map((c) => [`${c.instance} ${c.name}`, c]));
  const workspaces = new Map(doc.workspaces.map((w) => [w.slug, w]));
  doc.credentials.forEach((c, n) => {
    if (!instances.has(c.instance)) bad(`credentials[${n}].instance`, 'names no instance of the file');
  });
  doc.workspaces.forEach((w, n) => {
    const at = `workspaces[${n}]`;
    if (!instances.has(w.instance)) bad(`${at}.instance`, 'names no instance of the file');
    if ((w.mode === 'stored') !== (w.credential !== undefined))
      bad(`${at}.credential`, 'belongs to stored workspaces, and only to them');
    if (w.credential === undefined) return;
    const c = credentials.get(`${w.instance} ${w.credential}`);
    if (c === undefined) bad(`${at}.credential`, 'names no credential of that instance in the file');
    else if (c.role !== w.role) bad(`${at}.role`, 'must match the credential role');
  });
  doc.grants.forEach((g, n) => {
    const w = workspaces.get(g.workspace);
    if (w === undefined) bad(`grants[${n}].workspace`, 'names no workspace of the file');
    else if ((g.shopIds !== undefined) !== (w.role === 'operator'))
      bad(`grants[${n}].shopIds`, 'belongs to operator workspaces, which always state it ("all" or a list)');
  });
  return doc;
}
