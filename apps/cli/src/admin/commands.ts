// SPDX-License-Identifier: Apache-2.0
// The `admin <resource> <verb>` commands, written against the admin API only (see transport.ts). Resource references
// (`--instance harbor`, `--user ada@example.com`) are resolved to ids through the list endpoints, so a script can
// use names, and a name that matches nothing or more than one thing is an error.
import { DEFAULT_GROUPS } from '@mirakl-bridge/core';
import type { Env } from '../config.ts';
import { type FlagSpec, type Parsed, parseFlags, SECRET_HELP, UsageError } from './args.ts';
import { block, type Row, table } from './output.ts';
import {
  GRANT_ADD_WORDS,
  GRANT_WORDS,
  QUOTA_SPEC,
  quotaBody,
  quotaUsageText,
  USAGE_COLUMNS,
  usageRows,
  WORKSPACE_ADD_WORDS,
  WORKSPACE_WORDS,
} from './quota-flags.ts';
import { askYes, readSecret, type TtyLike } from './secret.ts';
import { ApiFailure, type Transport } from './transport.ts';

export interface Ctx {
  readonly t: Transport;
  readonly json: boolean;
  readonly env: Env;
  readonly stdin: TtyLike | undefined;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
}

const ID_RE = /^[a-z]{3}_[a-z2-7]{26}$/;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

async function call(ctx: Ctx, method: Method, path: string, body?: unknown): Promise<unknown> {
  const reply = await ctx.t.request(method, path, body);
  if (reply.status >= 400) {
    const e = (reply.json as { error?: { code?: string; message?: string; hint?: string } } | undefined)
      ?.error;
    throw new ApiFailure(
      reply.status,
      e?.code ?? 'MB_ERROR',
      e?.message ?? `The server answered ${reply.status}.`,
      e?.hint,
    );
  }
  return reply.json;
}

const qs = (q: Record<string, string | number | undefined>): string => {
  const entries = Object.entries(q).filter(([, v]) => v !== undefined);
  return entries.length === 0
    ? ''
    : `?${entries.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&')}`;
};

/** Every item of a list endpoint, following `next`, up to `max` items. */
async function listAll(
  ctx: Ctx,
  path: string,
  query: Record<string, string | number | undefined> = {},
  max = 10_000,
): Promise<Row[]> {
  const items: Row[] = [];
  let after: string | undefined;
  for (;;) {
    const page = (await call(ctx, 'GET', `${path}${qs({ ...query, limit: 100, after })}`)) as {
      items: Row[];
      next?: string;
    };
    items.push(...page.items);
    if (page.next === undefined || items.length >= max) return items.slice(0, max);
    after = page.next;
  }
}

type Ref = { path: string; label: string; match: (row: Row, ref: string) => boolean };
const REFS: Record<string, Ref> = {
  instance: { path: '/instances', label: 'instance', match: (r, x) => r['name'] === x },
  credential: { path: '/credentials', label: 'credential', match: (r, x) => r['name'] === x },
  workspace: { path: '/workspaces', label: 'workspace', match: (r, x) => r['slug'] === x },
  user: {
    path: '/users',
    label: 'user',
    match: (r, x) => r['email'] === x.toLowerCase() || r['name'] === x,
  },
};

async function resolve(
  ctx: Ctx,
  kind: keyof typeof REFS,
  ref: string | undefined,
  flag: string,
): Promise<string> {
  if (ref === undefined || ref === '') throw new UsageError(`${flag} is required.`);
  if (ID_RE.test(ref)) return ref;
  const spec = REFS[kind] as Ref;
  const hits = (await listAll(ctx, spec.path)).filter((r) => spec.match(r, ref));
  if (hits.length === 0)
    throw new UsageError(
      `No ${spec.label} matches that reference. List them with: mirakl-bridge admin ${kind} list`,
    );
  if (hits.length > 1)
    throw new UsageError(`More than one ${spec.label} matches that reference; use its id.`);
  return hits[0]?.['id'] as string;
}

// ---- rendering -----------------------------------------------------------------------------------------------------

const COLUMNS: Record<string, readonly string[]> = {
  instance: ['id', 'name', 'apiBase', 'tokenUrl', 'createdAt'],
  credential: ['id', 'name', 'instanceId', 'role', 'authKind', 'hint', 'validation', 'createdAt'],
  workspace: [
    'id',
    'slug',
    'name',
    'mode',
    'instanceId',
    'credentialId',
    'role',
    'groups',
    'customerData',
    'accounting',
    'writes',
    'writesExperimental',
    'approvalPolicy',
    'quotas',
    'createdAt',
  ],
  grant: [
    'id',
    'workspaceId',
    'userId',
    'groups',
    'customerData',
    'accounting',
    'writes',
    'shopIds',
    'quotas',
    'createdAt',
  ],
  token: [
    'id',
    'kind',
    'userId',
    'workspaceId',
    'name',
    'writes',
    'createdAt',
    'expiresAt',
    'revokedAt',
    'lastUsedAt',
  ],
  user: ['id', 'name', 'email', 'role', 'disabledAt', 'createdAt'],
  audit: ['seq', 'at', 'kind', 'action', 'outcome', 'userId', 'workspaceId', 'targetId', 'errorCode'],
  oauth: [
    'id',
    'kind',
    'name',
    'verifiedHost',
    'clientId',
    'liveDevices',
    'lastUsedAt',
    'createdAt',
    'disabledAt',
  ],
};
const LIST_COLUMNS: Record<string, readonly string[]> = {
  instance: ['id', 'name', 'apiBase'],
  credential: ['id', 'name', 'instanceId', 'role', 'authKind', 'validation'],
  workspace: ['id', 'slug', 'name', 'mode', 'role', 'groups'],
  grant: ['id', 'workspaceId', 'userId', 'groups', 'shopIds'],
  token: ['id', 'kind', 'userId', 'workspaceId', 'name', 'expiresAt', 'revokedAt'],
  user: ['id', 'name', 'email', 'role', 'disabledAt'],
  audit: ['seq', 'at', 'kind', 'action', 'outcome', 'userId', 'targetId', 'errorCode'],
  oauth: ['id', 'kind', 'name', 'verifiedHost', 'liveDevices', 'lastUsedAt', 'disabledAt'],
};

function showList(ctx: Ctx, resource: string, items: Row[]): void {
  if (ctx.json) ctx.out(JSON.stringify({ items }, null, 2));
  else ctx.out(table(LIST_COLUMNS[resource] as readonly string[], items));
}

function showOne(ctx: Ctx, resource: string, row: unknown, extra?: string): void {
  if (ctx.json) ctx.out(JSON.stringify(row, null, 2));
  else {
    ctx.out(block(COLUMNS[resource] as readonly string[], row as Row));
    if (extra !== undefined) ctx.out(extra);
  }
}

function showDone(ctx: Ctx, message: string, id: string): void {
  if (ctx.json) ctx.out(JSON.stringify({ ok: true, id }, null, 2));
  else ctx.out(message);
}

// ---- helpers -------------------------------------------------------------------------------------------------------

const str = (p: Parsed, k: string): string | undefined => p.flags[k] as string | undefined;
const num = (p: Parsed, k: string): number | undefined => p.flags[k] as number | undefined;
const bool = (p: Parsed, k: string): boolean | undefined => p.flags[k] as boolean | undefined;
const list = (p: Parsed, k: string): string[] | undefined => p.flags[k] as string[] | undefined;
const defined = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

function need(p: Parsed, k: string, flag = `--${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`): string {
  const v = str(p, k);
  if (v === undefined || v === '') throw new UsageError(`${flag} is required.`);
  return v;
}

function one(p: Parsed, what: string): string {
  if (p.positionals.length !== 1) throw new UsageError(`Give exactly one ${what}.`);
  return p.positionals[0] as string;
}

function noArgs(p: Parsed): void {
  if (p.positionals.length > 0)
    throw new UsageError('Unexpected argument (this command takes options only; see `admin help`).');
}

/** An epoch in milliseconds from an ISO date or a number. */
function timeFlag(name: string, value: string): number {
  const n = /^\d{10,}$/.test(value) ? Number(value) : Date.parse(value);
  if (!Number.isFinite(n))
    throw new UsageError(
      `--${name} must be an ISO date (2026-12-31 or 2026-12-31T10:00:00Z) or epoch milliseconds.`,
    );
  return n;
}

const SECRET_SPEC: FlagSpec = { 'secret-stdin': 'boolean', 'secret-env': 'string' };

async function secretFrom(ctx: Ctx, p: Parsed): Promise<string> {
  return readSecret({ stdin: bool(p, 'secretStdin'), env: str(p, 'secretEnv') }, ctx.env, ctx.stdin, (t) =>
    ctx.err(t.replace(/\n$/, '')),
  );
}

// ---- command table -------------------------------------------------------------------------------------------------

export interface Command {
  readonly flags: FlagSpec;
  readonly usage: string;
  run(ctx: Ctx, p: Parsed): Promise<void>;
}

const GROUP_HELP = `groups: comma-separated tool groups (default ${DEFAULT_GROUPS.join(',')})`;

export const COMMANDS: Record<string, Command> = {
  'key status': {
    flags: {},
    usage: "key status   (master key versions and the Worker's scheduled rotation, remote or local)",
    async run(ctx, p) {
      noArgs(p);
      const s = (await call(ctx, 'GET', '/key-rotation')) as {
        currentVersion: number;
        knownVersions: number[];
        onOtherVersion: number;
        rotation: null | {
          state: string;
          rewrapped: number;
          failedCount: number;
          updatedAt: number;
          failed: Array<{ id: string; name: string; code: string }>;
        };
      };
      if (ctx.json) {
        ctx.out(JSON.stringify(s, null, 2));
        return;
      }
      ctx.out(`Master key: v${s.currentVersion} (known: ${s.knownVersions.map((v) => `v${v}`).join(', ')})`);
      ctx.out(`Credentials on another key version than v${s.currentVersion}: ${s.onOtherVersion}`);
      if (s.rotation === null) {
        ctx.out(
          'Scheduled rotation: nothing recorded (it runs on a Worker while MB_MASTER_KEY_PREVIOUS is set).',
        );
        return;
      }
      ctx.out(
        `Scheduled rotation: ${s.rotation.state}; ${s.rotation.rewrapped} re-wrapped, ${s.rotation.failedCount} unreadable; last run ${new Date(s.rotation.updatedAt).toISOString()}`,
      );
      for (const f of s.rotation.failed) ctx.out(`  unreadable: ${f.name} (${f.id}): ${f.code}`);
    },
  },
  'instance add': {
    flags: { name: 'string', url: 'string', environment: 'string', 'token-url': 'string' },
    usage:
      'instance add --name NAME --url https://<instance>.mirakl.net [--environment production|test|preprod|dev | --token-url URL]',
    async run(ctx, p) {
      noArgs(p);
      const created = await call(
        ctx,
        'POST',
        '/instances',
        defined({
          name: need(p, 'name'),
          apiBase: need(p, 'url'),
          environment: str(p, 'environment'),
          tokenUrl: str(p, 'tokenUrl'),
        }),
      );
      showOne(ctx, 'instance', created);
    },
  },
  'instance list': {
    flags: {},
    usage: 'instance list',
    async run(ctx, p) {
      noArgs(p);
      showList(ctx, 'instance', await listAll(ctx, '/instances'));
    },
  },
  'instance show': {
    flags: {},
    usage: 'instance show <name|id>',
    async run(ctx, p) {
      showOne(
        ctx,
        'instance',
        await call(
          ctx,
          'GET',
          `/instances/${await resolve(ctx, 'instance', one(p, 'instance'), 'instance')}`,
        ),
      );
    },
  },
  'instance remove': {
    flags: {},
    usage: 'instance remove <name|id>',
    async run(ctx, p) {
      const id = await resolve(ctx, 'instance', one(p, 'instance'), 'instance');
      await call(ctx, 'DELETE', `/instances/${id}`);
      showDone(ctx, `Removed instance ${id}.`, id);
    },
  },

  'credential add': {
    flags: {
      instance: 'string',
      name: 'string',
      role: 'string',
      auth: 'string',
      'client-id': 'string',
      'shop-id': 'number',
      ...SECRET_SPEC,
    },
    usage:
      'credential add --instance <name|id> --name NAME --role operator|seller [--auth api-key|bearer|oauth2] [--client-id ID] [--shop-id N] (--secret-stdin | --secret-env NAME)',
    async run(ctx, p) {
      noArgs(p);
      const role = need(p, 'role');
      const authKind = str(p, 'auth') ?? (role === 'seller' ? 'api-key' : 'bearer');
      const secret = await secretFrom(ctx, p);
      const instanceId = await resolve(ctx, 'instance', str(p, 'instance'), '--instance');
      const created = await call(
        ctx,
        'POST',
        '/credentials',
        defined({
          instanceId,
          name: need(p, 'name'),
          role,
          authKind,
          secret,
          clientId: str(p, 'clientId'),
          shopId: num(p, 'shopId'),
        }),
      );
      showOne(ctx, 'credential', created);
    },
  },
  'credential list': {
    flags: { instance: 'string' },
    usage: 'credential list [--instance <name|id>]',
    async run(ctx, p) {
      noArgs(p);
      const instanceId =
        str(p, 'instance') === undefined
          ? undefined
          : await resolve(ctx, 'instance', str(p, 'instance'), '--instance');
      showList(ctx, 'credential', await listAll(ctx, '/credentials', { instanceId }));
    },
  },
  'credential show': {
    flags: {},
    usage: 'credential show <name|id>',
    async run(ctx, p) {
      showOne(
        ctx,
        'credential',
        await call(
          ctx,
          'GET',
          `/credentials/${await resolve(ctx, 'credential', one(p, 'credential'), 'credential')}`,
        ),
      );
    },
  },
  'credential remove': {
    flags: {},
    usage: 'credential remove <name|id>',
    async run(ctx, p) {
      const id = await resolve(ctx, 'credential', one(p, 'credential'), 'credential');
      await call(ctx, 'DELETE', `/credentials/${id}`);
      showDone(ctx, `Removed credential ${id}.`, id);
    },
  },
  'credential rotate-secret': {
    flags: { ...SECRET_SPEC },
    usage: 'credential rotate-secret <name|id> (--secret-stdin | --secret-env NAME)',
    async run(ctx, p) {
      const ref = one(p, 'credential');
      const secret = await secretFrom(ctx, p);
      const id = await resolve(ctx, 'credential', ref, 'credential');
      showOne(ctx, 'credential', await call(ctx, 'PUT', `/credentials/${id}/secret`, { secret }));
    },
  },
  'credential validate': {
    flags: {},
    usage: 'credential validate <name|id>',
    async run(ctx, p) {
      const id = await resolve(ctx, 'credential', one(p, 'credential'), 'credential');
      showOne(ctx, 'credential', await call(ctx, 'POST', `/credentials/${id}/validate`));
    },
  },

  'workspace add': {
    flags: {
      ...QUOTA_SPEC,
      slug: 'string',
      name: 'string',
      instance: 'string',
      credential: 'string',
      mode: 'string',
      role: 'string',
      groups: 'list',
      'customer-data': 'boolean',
      accounting: 'boolean',
      writes: 'boolean',
      'writes-experimental': 'boolean',
      'approval-policy': 'string',
      locale: 'string',
    },
    usage:
      `workspace add --slug SLUG --name NAME --instance <name|id> [--credential <name|id>] [--mode stored|pass-through|personal] [--role operator|seller] [--groups a,b] [--customer-data] [--accounting] [--writes] [--writes-experimental] [--approval-policy panel|client] [--locale en_US]  (${GROUP_HELP})` +
      ` ${quotaUsageText('N')}`,
    async run(ctx, p) {
      noArgs(p);
      const instanceId = await resolve(ctx, 'instance', str(p, 'instance'), '--instance');
      const credentialId =
        str(p, 'credential') === undefined
          ? undefined
          : await resolve(ctx, 'credential', str(p, 'credential'), '--credential');
      const created = await call(
        ctx,
        'POST',
        '/workspaces',
        defined({
          slug: need(p, 'slug'),
          name: need(p, 'name'),
          mode: str(p, 'mode'),
          instanceId,
          credentialId,
          role: str(p, 'role'),
          groups: list(p, 'groups') ?? [...DEFAULT_GROUPS],
          customerData: bool(p, 'customerData'),
          accounting: bool(p, 'accounting'),
          writes: bool(p, 'writes'),
          writesExperimental: bool(p, 'writesExperimental'),
          approvalPolicy: str(p, 'approvalPolicy'),
          locale: str(p, 'locale'),
          quotas: quotaBody(p, WORKSPACE_ADD_WORDS),
        }),
      );
      showOne(ctx, 'workspace', created);
    },
  },
  'workspace list': {
    flags: {},
    usage: 'workspace list',
    async run(ctx, p) {
      noArgs(p);
      showList(ctx, 'workspace', await listAll(ctx, '/workspaces'));
    },
  },
  'workspace show': {
    flags: {},
    usage: 'workspace show <slug|id>',
    async run(ctx, p) {
      showOne(
        ctx,
        'workspace',
        await call(
          ctx,
          'GET',
          `/workspaces/${await resolve(ctx, 'workspace', one(p, 'workspace'), 'workspace')}`,
        ),
      );
    },
  },
  'workspace update': {
    flags: {
      ...QUOTA_SPEC,
      name: 'string',
      groups: 'list',
      'customer-data': 'boolean',
      accounting: 'boolean',
      writes: 'boolean',
      'writes-experimental': 'boolean',
      'approval-policy': 'string',
      locale: 'string',
    },
    usage:
      'workspace update <slug|id> [--name NAME] [--groups a,b] [--customer-data|--no-customer-data] [--accounting|--no-accounting] [--writes|--no-writes] [--writes-experimental|--no-writes-experimental] [--approval-policy panel|client] [--locale en_US]' +
      ` ${quotaUsageText('N|none')}`,
    async run(ctx, p) {
      const id = await resolve(ctx, 'workspace', one(p, 'workspace'), 'workspace');
      const patch = defined({
        name: str(p, 'name'),
        groups: list(p, 'groups'),
        customerData: bool(p, 'customerData'),
        accounting: bool(p, 'accounting'),
        writes: bool(p, 'writes'),
        writesExperimental: bool(p, 'writesExperimental'),
        approvalPolicy: str(p, 'approvalPolicy'),
        locale: str(p, 'locale'),
        quotas: quotaBody(p, WORKSPACE_WORDS),
      });
      showOne(ctx, 'workspace', await call(ctx, 'PATCH', `/workspaces/${id}`, patch));
    },
  },
  'workspace usage': {
    flags: {},
    usage: 'workspace usage <slug|id>   (quotas and what each person used of them today and this month, UTC)',
    async run(ctx, p) {
      const id = await resolve(ctx, 'workspace', one(p, 'workspace'), 'workspace');
      const items = await listAll(ctx, `/workspaces/${id}/usage`);
      if (ctx.json) ctx.out(JSON.stringify({ items }, null, 2));
      else ctx.out(table(USAGE_COLUMNS, usageRows(items)));
    },
  },
  'workspace remove': {
    flags: {},
    usage: 'workspace remove <slug|id>',
    async run(ctx, p) {
      const id = await resolve(ctx, 'workspace', one(p, 'workspace'), 'workspace');
      await call(ctx, 'DELETE', `/workspaces/${id}`);
      showDone(ctx, `Removed workspace ${id} (its grants are deleted and its device tokens revoked).`, id);
    },
  },

  'grant add': {
    flags: {
      ...QUOTA_SPEC,
      workspace: 'string',
      user: 'string',
      groups: 'list',
      'customer-data': 'boolean',
      accounting: 'boolean',
      writes: 'boolean',
      'shop-ids': 'list',
    },
    usage:
      "grant add --workspace <slug|id> --user <email|id> [--groups a,b] [--customer-data] [--accounting] [--writes] [--shop-ids 1,2]  (default groups: the workspace's)" +
      ` ${quotaUsageText('N|unlimited')}`,
    async run(ctx, p) {
      noArgs(p);
      const workspaceId = await resolve(ctx, 'workspace', str(p, 'workspace'), '--workspace');
      const userId = await resolve(ctx, 'user', str(p, 'user'), '--user');
      let groups = list(p, 'groups');
      if (groups === undefined)
        groups = ((await call(ctx, 'GET', `/workspaces/${workspaceId}`)) as { groups: string[] }).groups;
      const created = await call(
        ctx,
        'POST',
        '/grants',
        defined({
          workspaceId,
          userId,
          groups,
          customerData: bool(p, 'customerData'),
          accounting: bool(p, 'accounting'),
          writes: bool(p, 'writes'),
          shopIds: shopIds(p),
          quotas: quotaBody(p, GRANT_ADD_WORDS),
        }),
      );
      showOne(ctx, 'grant', created);
    },
  },
  'grant list': {
    flags: { workspace: 'string', user: 'string' },
    usage: 'grant list [--workspace <slug|id>] [--user <email|id>]',
    async run(ctx, p) {
      noArgs(p);
      const workspaceId =
        str(p, 'workspace') === undefined
          ? undefined
          : await resolve(ctx, 'workspace', str(p, 'workspace'), '--workspace');
      const userId =
        str(p, 'user') === undefined ? undefined : await resolve(ctx, 'user', str(p, 'user'), '--user');
      showList(ctx, 'grant', await listAll(ctx, '/grants', { workspaceId, userId }));
    },
  },
  'grant show': {
    flags: {},
    usage: 'grant show <id>',
    async run(ctx, p) {
      showOne(ctx, 'grant', await call(ctx, 'GET', `/grants/${idArg(p, 'grant')}`));
    },
  },
  'grant update': {
    flags: {
      ...QUOTA_SPEC,
      groups: 'list',
      'customer-data': 'boolean',
      accounting: 'boolean',
      writes: 'boolean',
      'shop-ids': 'list',
      'all-shops': 'boolean',
    },
    usage:
      'grant update <id> [--groups a,b] [--customer-data|--no-customer-data] [--accounting|--no-accounting] [--writes|--no-writes] [--shop-ids 1,2 | --all-shops]' +
      ` ${quotaUsageText('N|unlimited|inherit')}`,
    async run(ctx, p) {
      const id = idArg(p, 'grant');
      if (bool(p, 'allShops') === true && list(p, 'shopIds') !== undefined)
        throw new UsageError('Use --shop-ids or --all-shops, not both.');
      const patch = defined({
        groups: list(p, 'groups'),
        customerData: bool(p, 'customerData'),
        accounting: bool(p, 'accounting'),
        writes: bool(p, 'writes'),
        shopIds: bool(p, 'allShops') === true ? null : shopIds(p),
        quotas: quotaBody(p, GRANT_WORDS),
      });
      showOne(ctx, 'grant', await call(ctx, 'PATCH', `/grants/${id}`, patch));
    },
  },
  'grant remove': {
    flags: {},
    usage: 'grant remove <id>',
    async run(ctx, p) {
      const id = idArg(p, 'grant');
      await call(ctx, 'DELETE', `/grants/${id}`);
      showDone(ctx, `Removed grant ${id} (that user's device tokens for the workspace stop working).`, id);
    },
  },

  'token create': {
    flags: {
      user: 'string',
      workspace: 'string',
      kind: 'string',
      name: 'string',
      writes: 'boolean',
      'expires-days': 'number',
      'token-only': 'boolean',
    },
    usage:
      'token create --user <email|id> --name LABEL [--workspace <slug|id>] [--kind device|admin] [--writes] [--expires-days N] [--token-only]',
    async run(ctx, p) {
      noArgs(p);
      const kind = str(p, 'kind') ?? 'device';
      if (str(p, 'name') === 'local-cli')
        throw new UsageError('The token name local-cli is reserved for the sessions of local commands.');
      const userId = await resolve(ctx, 'user', str(p, 'user'), '--user');
      const workspaceId =
        str(p, 'workspace') === undefined
          ? undefined
          : await resolve(ctx, 'workspace', str(p, 'workspace'), '--workspace');
      const created = (await call(
        ctx,
        'POST',
        '/tokens',
        defined({
          kind,
          userId,
          workspaceId,
          name: need(p, 'name'),
          writes: bool(p, 'writes'),
          expiresInDays: num(p, 'expiresDays'),
        }),
      )) as Row & { token: string };
      printToken(ctx, p, created);
    },
  },
  'token list': {
    flags: { user: 'string', workspace: 'string', kind: 'string', all: 'boolean' },
    usage: 'token list [--user <email|id>] [--workspace <slug|id>] [--kind device|admin] [--all]',
    async run(ctx, p) {
      noArgs(p);
      const userId =
        str(p, 'user') === undefined ? undefined : await resolve(ctx, 'user', str(p, 'user'), '--user');
      const workspaceId =
        str(p, 'workspace') === undefined
          ? undefined
          : await resolve(ctx, 'workspace', str(p, 'workspace'), '--workspace');
      let items = await listAll(ctx, '/tokens', { userId, workspaceId, kind: str(p, 'kind') });
      // Every local command mints a session token named local-cli (revoked when it ends): hidden unless asked for.
      if (bool(p, 'all') !== true) items = items.filter((t) => t['name'] !== 'local-cli');
      showList(ctx, 'token', items);
    },
  },
  'token show': {
    flags: {},
    usage: 'token show <id>',
    async run(ctx, p) {
      showOne(ctx, 'token', await call(ctx, 'GET', `/tokens/${idArg(p, 'token')}`));
    },
  },
  'token revoke': {
    flags: {},
    usage: 'token revoke <id>',
    async run(ctx, p) {
      showOne(ctx, 'token', await call(ctx, 'POST', `/tokens/${idArg(p, 'token')}/revoke`));
    },
  },

  'user add': {
    flags: { name: 'string', email: 'string', role: 'string' },
    usage: 'user add --name NAME --email EMAIL [--role member|admin|owner]',
    async run(ctx, p) {
      noArgs(p);
      showOne(
        ctx,
        'user',
        await call(
          ctx,
          'POST',
          '/users',
          defined({ name: need(p, 'name'), email: need(p, 'email'), role: str(p, 'role') }),
        ),
      );
    },
  },
  'user list': {
    flags: {},
    usage: 'user list',
    async run(ctx, p) {
      noArgs(p);
      showList(ctx, 'user', await listAll(ctx, '/users'));
    },
  },
  'user show': {
    flags: {},
    usage: 'user show <email|id>',
    async run(ctx, p) {
      showOne(
        ctx,
        'user',
        await call(ctx, 'GET', `/users/${await resolve(ctx, 'user', one(p, 'user'), 'user')}`),
      );
    },
  },
  'user update': {
    flags: { name: 'string', role: 'string', disabled: 'boolean' },
    usage: 'user update <email|id> [--name NAME] [--role member|admin|owner] [--disabled|--no-disabled]',
    async run(ctx, p) {
      const id = await resolve(ctx, 'user', one(p, 'user'), 'user');
      showOne(
        ctx,
        'user',
        await call(
          ctx,
          'PATCH',
          `/users/${id}`,
          defined({ name: str(p, 'name'), role: str(p, 'role'), disabled: bool(p, 'disabled') }),
        ),
      );
    },
  },
  'user erase': {
    flags: { user: 'string', yes: 'boolean' },
    usage:
      'user erase --user <email|id> [--yes]  (owner only; revokes tokens, deletes grants, replaces name and email; keeps the id; cannot be undone)',
    async run(ctx, p) {
      noArgs(p);
      const id = await resolve(ctx, 'user', str(p, 'user'), '--user');
      if (bool(p, 'yes') !== true) {
        if (ctx.stdin === undefined)
          throw new UsageError(
            'Erasing a person cannot be undone: pass --yes to confirm, or run it in a terminal.',
          );
        const who = (await call(ctx, 'GET', `/users/${id}`)) as Row;
        const ok = await askYes(
          ctx.stdin,
          ctx.err,
          `Erase ${String(who['email'])} (${id})? Their tokens are revoked, their grants deleted, their name and email replaced.`,
        );
        if (!ok) {
          ctx.err('Cancelled. Nothing was changed.');
          throw new UsageError('Not confirmed.');
        }
      }
      showOne(ctx, 'user', await call(ctx, 'POST', `/users/${id}/erase`));
    },
  },

  'user unbind': {
    flags: { user: 'string' },
    usage:
      'user unbind --user <email|id>  (removes the sign-in identity and ends the sessions; the next sign-in binds again by email; owner only for admins and owners)',
    async run(ctx, p) {
      noArgs(p);
      const id = await resolve(ctx, 'user', str(p, 'user'), '--user');
      await call(ctx, 'POST', `/users/${id}/unbind`);
      ctx.out('Unbound. Their sessions ended.');
    },
  },

  'session end-all': {
    flags: { yes: 'boolean' },
    usage:
      'session end-all [--yes]  (owner only; signs everyone out of the panel; device tokens and connected apps keep working)',
    async run(ctx, p) {
      noArgs(p);
      if (bool(p, 'yes') !== true) {
        if (ctx.stdin === undefined)
          throw new UsageError('This signs everyone out: pass --yes to confirm, or run it in a terminal.');
        if (!(await askYes(ctx.stdin, ctx.err, 'End every browser session on this server?'))) {
          ctx.err('Cancelled. Nothing was changed.');
          throw new UsageError('Not confirmed.');
        }
      }
      const out = (await call(ctx, 'POST', '/sessions/end-all')) as { ended: number };
      ctx.out(
        ctx.json
          ? JSON.stringify(out, null, 2)
          : `Ended ${out.ended} session(s). Device tokens and connected apps keep working: see \`token list\` and \`oauth clients\`.`,
      );
    },
  },

  'oauth clients': {
    flags: {},
    usage:
      'oauth clients   (the apps connected with OAuth: kind, verified host, live devices, disabled or not)',
    async run(ctx, p) {
      noArgs(p);
      showList(ctx, 'oauth', await listAll(ctx, '/oauth/clients'));
    },
  },
  'oauth disable': {
    flags: {},
    usage: 'oauth disable <client-id>  (revokes every device of the app at once and refuses new connections)',
    async run(ctx, p) {
      showOne(ctx, 'oauth', await call(ctx, 'POST', `/oauth/clients/${idArg(p, 'oauth client')}/disable`));
    },
  },
  'oauth enable': {
    flags: {},
    usage: 'oauth enable <client-id>  (devices revoked by disabling stay revoked)',
    async run(ctx, p) {
      showOne(ctx, 'oauth', await call(ctx, 'POST', `/oauth/clients/${idArg(p, 'oauth client')}/enable`));
    },
  },
  'oauth dcr': {
    flags: {},
    usage:
      'oauth dcr [on|off]  (shows, or with on or off sets, whether apps may register themselves; setting is owner only)',
    async run(ctx, p) {
      if (p.positionals.length > 1) throw new UsageError('Give on or off, or nothing to show the setting.');
      const want = p.positionals[0];
      if (want !== undefined && want !== 'on' && want !== 'off')
        throw new UsageError('Give on or off, or nothing to show the setting.');
      const r = (await (want === undefined
        ? call(ctx, 'GET', '/oauth/settings')
        : call(ctx, 'PUT', '/oauth/settings', { dcr: want === 'on' }))) as {
        dcr: boolean;
        served: boolean;
        clientHosts: string[];
      };
      if (ctx.json) ctx.out(JSON.stringify(r, null, 2));
      else
        ctx.out(
          `Self-registered apps (DCR): ${r.dcr ? 'on' : 'off'}. OAuth is ${r.served ? 'served' : 'not served'}.`,
        );
    },
  },

  'audit list': {
    flags: { workspace: 'string', user: 'string', since: 'string', limit: 'number' },
    usage:
      'audit list [--workspace <slug|id>] [--user <email|id>] [--since ISO-date] [--limit N]  (newest first, default 100 rows)',
    async run(ctx, p) {
      noArgs(p);
      const workspace =
        str(p, 'workspace') === undefined
          ? undefined
          : await resolve(ctx, 'workspace', str(p, 'workspace'), '--workspace');
      const user =
        str(p, 'user') === undefined ? undefined : await resolve(ctx, 'user', str(p, 'user'), '--user');
      const since = str(p, 'since') === undefined ? undefined : timeFlag('since', str(p, 'since') as string);
      const max = num(p, 'limit') ?? 100;
      if (max < 1) throw new UsageError('--limit must be at least 1.');
      showList(ctx, 'audit', await listAll(ctx, '/audit', { workspace, user, since }, max));
    },
  },
  'audit purge': {
    flags: { before: 'string' },
    usage:
      'audit purge [--before ISO-date]  (default: older than MB_AUDIT_RETENTION_DAYS of the server, 90 days unless set; owners only)',
    async run(ctx, p) {
      noArgs(p);
      const before =
        str(p, 'before') === undefined ? undefined : timeFlag('before', str(p, 'before') as string);
      const r = (await call(ctx, 'POST', '/audit/purge', before === undefined ? undefined : { before })) as {
        deleted: number;
        before: number;
        complete: boolean;
      };
      if (ctx.json) ctx.out(JSON.stringify(r, null, 2));
      else
        ctx.out(
          `Deleted ${r.deleted} audit row(s) older than ${new Date(r.before).toISOString()}${r.complete ? '.' : '. More remain: run the command again.'}`,
        );
    },
  },
};

function idArg(p: Parsed, what: string): string {
  const id = one(p, `${what} id`);
  if (!ID_RE.test(id))
    throw new UsageError(`That is not a ${what} id (see: mirakl-bridge admin ${what} list).`);
  return id;
}

function shopIds(p: Parsed): number[] | undefined {
  const raw = list(p, 'shopIds');
  if (raw === undefined) return undefined;
  const ids = raw.map(Number);
  if (ids.length === 0 || ids.some((n) => !Number.isSafeInteger(n) || n < 1))
    throw new UsageError('--shop-ids must be a comma-separated list of shop ids.');
  return ids;
}

/** A token is shown once, on stdout only. */
export function printToken(ctx: Ctx, p: Parsed, created: Row & { token: string }): void {
  if (bool(p, 'tokenOnly') === true) {
    ctx.out(created.token);
    return;
  }
  if (ctx.json) {
    ctx.out(JSON.stringify(created, null, 2));
    return;
  }
  const { token, ...record } = created;
  ctx.out(block(COLUMNS['token'] as readonly string[], record));
  ctx.out(`\nToken (shown once, copy it now): ${token}`);
}

export function parseCommand(
  args: readonly string[],
): { name: string; command: Command; parsed: Parsed } | undefined {
  const [resource, verb, ...rest] = args;
  const name = `${resource} ${verb}`;
  const command = COMMANDS[name];
  if (command === undefined) return undefined;
  return { name, command, parsed: parseFlags(rest, command.flags) };
}

export { SECRET_HELP };
