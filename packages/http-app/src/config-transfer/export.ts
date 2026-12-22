// SPDX-License-Identifier: Apache-2.0
// Writes the configuration of this server as a file (ADR-0031): instances, shared credentials, workspaces and grants.
// Never tokens, sessions, identities, OAuth clients, audit, pending writes, counters or anyone's personal key. Secrets
// go in only when a passphrase is given, each sealed under it; the plaintext lives only between the two sealings.
import { credentialAad, fileMac, newFileKeys, passphraseProblem, seal, unseal } from '@mirakl-bridge/auth';
import { type Page, type PageRequest, QUOTA_FIELDS } from '@mirakl-bridge/storage';
import type { AppDeps } from '../deps.ts';
import {
  CONFIG_FILE_FORMAT,
  CONFIG_FILE_MAX,
  CONFIG_FILE_MAX_BYTES,
  CONFIG_FILE_VERSION,
  ConfigFileError,
  type FileCredential,
  parseConfigDocument,
} from './format.ts';

/** What a secret is bound to in the file: the record it belongs to, including where it may be sent. */
export function fileSecretAad(
  instance: { readonly apiBase: string; readonly tokenUrl?: string | undefined },
  c: Omit<FileCredential, 'secret'>,
): string {
  return JSON.stringify([
    'mb-config-secret:v1',
    c.instance,
    instance.apiBase,
    instance.tokenUrl ?? null,
    c.name,
    c.role,
    c.authKind,
    c.clientId ?? null,
    c.shopId ?? null,
  ]);
}

export async function listEvery<T>(
  list: (page: PageRequest) => Promise<Page<T>>,
  max = Number.POSITIVE_INFINITY,
  what = 'records',
): Promise<T[]> {
  const out: T[] = [];
  let after: string | undefined;
  do {
    const page = await list({ limit: 100, ...(after === undefined ? {} : { after }) });
    out.push(...page.items);
    if (out.length > max)
      throw new ConfigFileError(`This server has more ${what} than a configuration file holds (${max}).`);
    after = page.next;
  } while (after !== undefined);
  return out;
}

/** All four figures, `unset` naming what an absent one means. */
const everyQuota = (quotas: object | undefined, unset: 'unlimited' | 'workspace') =>
  Object.fromEntries(
    QUOTA_FIELDS.map((f) => [f, (quotas as Record<string, unknown> | undefined)?.[f] ?? unset]),
  );

function sortByName(list: unknown, key: (record: Record<string, unknown>) => unknown[]): void {
  const text = (r: unknown): string => key(r as Record<string, unknown>).join(' ');
  (list as unknown[]).sort((a, b) => (text(a) < text(b) ? -1 : text(a) > text(b) ? 1 : 0));
}

export interface ExportedConfig {
  /** The file's content. */
  readonly text: string;
  readonly counts: Readonly<Record<'instances' | 'credentials' | 'workspaces' | 'grants', number>>;
  readonly secrets: boolean;
}

/** `passphrase`: include the secrets, sealed under it. Without one the file holds no secret. */
export async function exportConfig(deps: AppDeps, passphrase?: string): Promise<ExportedConfig> {
  const { storage, keyring, random } = deps;
  if (passphrase !== undefined) {
    const problem = passphraseProblem(passphrase);
    if (problem !== undefined) throw new ConfigFileError(problem);
  }
  const instances = await listEvery((p) => storage.instances.list(p), CONFIG_FILE_MAX.instances, 'instances');
  const credentials = await listEvery(
    (p) => storage.credentials.listShared(p),
    CONFIG_FILE_MAX.credentials,
    'credentials',
  );
  const workspaces = await listEvery(
    (p) => storage.workspaces.list(p),
    CONFIG_FILE_MAX.workspaces,
    'workspaces',
  );
  const grants = await listEvery((p) => storage.grants.list(p), CONFIG_FILE_MAX.grants, 'grants');
  const emails = new Map<string, string>();
  const userIds = [...new Set(grants.map((g) => g.userId))];
  for (let at = 0; at < userIds.length; at += 100)
    for (const user of await storage.users.getMany(userIds.slice(at, at + 100)))
      emails.set(user.id, user.email);
  const instanceById = new Map(instances.map((i) => [i.id, i]));
  const credentialById = new Map(credentials.map((c) => [c.id, c]));
  const slugById = new Map(workspaces.map((w) => [w.id, w.slug]));
  const roleById = new Map(workspaces.map((w) => [w.id, w.role]));
  const keys = passphrase === undefined ? undefined : await newFileKeys(passphrase, random);
  // Audited before anything leaves: no row, no file.
  await storage.audit.append({
    at: deps.clock.now(),
    kind: 'admin',
    action: keys === undefined ? 'config.export' : 'config.export-secrets',
    outcome: 'ok',
  });

  const fileCredentials: FileCredential[] = [];
  for (const c of credentials) {
    const instance = instanceById.get(c.instanceId);
    if (instance === undefined) continue;
    const entry: FileCredential = {
      instance: instance.name,
      name: c.name,
      role: c.role,
      authKind: c.authKind,
      ...(c.clientId === undefined ? {} : { clientId: c.clientId }),
      ...(c.shopId === undefined ? {} : { shopId: c.shopId }),
    };
    if (keys !== undefined) {
      let plain: string;
      try {
        plain = (await unseal(keyring, c.sealed, credentialAad(c))).reveal();
      } catch {
        throw new ConfigFileError(
          `The stored secret of credential "${c.name}" could not be opened: check MB_MASTER_KEY (and MB_MASTER_KEY_PREVIOUS). Nothing was written.`,
        );
      }
      entry.secret = (await seal(
        keys.keyring,
        plain,
        fileSecretAad(instance, entry),
        random,
      )) as FileCredential['secret'];
    }
    fileCredentials.push(entry);
  }

  const document: Record<string, unknown> = {
    format: CONFIG_FILE_FORMAT,
    version: CONFIG_FILE_VERSION,
    createdAt: deps.clock.now(),
    instances: instances.map((i) => ({
      name: i.name,
      apiBase: i.apiBase,
      ...(i.tokenUrl === undefined ? {} : { tokenUrl: i.tokenUrl }),
    })),
    credentials: fileCredentials,
    workspaces: workspaces.flatMap((w) => {
      const instance = instanceById.get(w.instanceId);
      const credential = w.credentialId === undefined ? undefined : credentialById.get(w.credentialId);
      if (instance === undefined || (w.mode === 'stored' && credential === undefined)) return [];
      return [
        {
          slug: w.slug,
          name: w.name,
          mode: w.mode,
          instance: instance.name,
          ...(credential === undefined ? {} : { credential: credential.name }),
          role: w.role,
          groups: w.groups,
          customerData: w.customerData,
          accounting: w.accounting,
          writes: w.writes,
          writesExperimental: w.writesExperimental,
          approvalPolicy: w.approvalPolicy,
          ...(w.locale === undefined ? {} : { locale: w.locale }),
          quotas: everyQuota(w.quotas, 'unlimited'),
        },
      ];
    }),
    grants: grants.flatMap((g) => {
      const workspace = slugById.get(g.workspaceId);
      const mail = emails.get(g.userId);
      if (workspace === undefined || mail === undefined) return [];
      return [
        {
          workspace,
          email: mail,
          groups: g.groups,
          customerData: g.customerData,
          accounting: g.accounting,
          writes: g.writes,
          ...(roleById.get(g.workspaceId) === 'operator' ? { shopIds: g.shopIds ?? 'all' } : {}),
          quotas: everyQuota(g.quotas, 'workspace'),
        },
      ];
    }),
  };
  // Listing order follows creation time and random ids: sort by name, so two exports of one configuration compare.
  sortByName(document['instances'], (i) => [i['name']]);
  sortByName(document['credentials'], (c) => [c['instance'], c['name']]);
  sortByName(document['workspaces'], (w) => [w['slug']]);
  sortByName(document['grants'], (g) => [g['workspace'], g['email']]);
  if (keys !== undefined) {
    document['protection'] = keys.protection;
    document['mac'] = await fileMac(keys, document);
  }
  // What is written is what an import accepts.
  const checked = parseConfigDocument(document);
  const text = `${JSON.stringify(document, null, 1)}\n`;
  if (new TextEncoder().encode(text).length > CONFIG_FILE_MAX_BYTES)
    throw new ConfigFileError('The configuration is larger than a configuration file may be.');
  return {
    text,
    counts: {
      instances: checked.instances.length,
      credentials: checked.credentials.length,
      workspaces: checked.workspaces.length,
      grants: checked.grants.length,
    },
    secrets: keys !== undefined,
  };
}
