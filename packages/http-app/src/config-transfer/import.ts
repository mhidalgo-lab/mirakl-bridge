// SPDX-License-Identifier: Apache-2.0
// Reads a configuration file (ADR-0031) and merges it into this server: authenticate, validate, plan, and only then
// apply the whole plan in one batch. Records are matched by name; an existing one is left alone unless `update` is
// asked for, and its identity (an instance's addresses, a workspace's instance, credential, mode and role) never
// changes. A switch that widens access is applied only with `allowSwitches`. No instance is called.
import {
  credentialAad,
  type FileKeys,
  openFileKeys,
  parseProtection,
  seal,
  unseal,
  verifyFileMac,
} from '@mirakl-bridge/auth';
import { type Secret, serverTokenUrlProblems } from '@mirakl-bridge/core';
import {
  type ConfigChanges,
  type CredentialRecord,
  type NewAuditRecord,
  newId,
  QUOTA_FIELDS,
  type SealedSecret,
  type WorkspaceRecord,
} from '@mirakl-bridge/storage';
import { ApiError } from '../admin/errors.ts';
import { checkInstanceAddress } from '../admin/instances.ts';
import { CredentialCreate } from '../admin/schemas.ts';
import type { AppDeps } from '../deps.ts';
import { fileSecretAad, listEvery } from './export.ts';
import {
  CONFIG_FILE_FORMAT,
  CONFIG_FILE_MAX_BYTES,
  CONFIG_FILE_VERSION,
  type ConfigDocument,
  ConfigFileError,
  type FileCredential,
  parseConfigDocument,
} from './format.ts';

export interface PlanItem {
  readonly kind: 'instance' | 'credential' | 'workspace' | 'grant';
  readonly name: string;
  readonly action: 'create' | 'update' | 'unchanged' | 'skip';
  readonly reason?: string;
  /** Fields that differ from the record on this server. */
  readonly fields?: readonly string[];
}

export interface ImportPlan {
  readonly items: readonly PlanItem[];
  /** Data and write switches the file would turn on; applying them needs `allowSwitches`. */
  readonly switches: readonly string[];
  /** False: the file has no passphrase protection, so nothing proves who wrote it. */
  readonly authenticated: boolean;
  readonly applied: boolean;
}

export interface ImportOptions {
  readonly passphrase?: string;
  readonly apply?: boolean;
  readonly update?: boolean;
  readonly allowSwitches?: boolean;
}

/** Size, JSON, then authentication (before the content is looked at), then the strict shape. */
async function read(
  text: string,
  passphrase: string | undefined,
): Promise<{ doc: ConfigDocument; keys: FileKeys | undefined }> {
  const tooLarge = () => new ConfigFileError(`The file is larger than ${CONFIG_FILE_MAX_BYTES} bytes.`);
  if (text.length > CONFIG_FILE_MAX_BYTES || new TextEncoder().encode(text).length > CONFIG_FILE_MAX_BYTES)
    throw tooLarge();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ConfigFileError('The file is not JSON.');
  }
  const o = (value !== null && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  if (o['format'] !== CONFIG_FILE_FORMAT)
    throw new ConfigFileError('This is not a mirakl-bridge configuration file.');
  if (o['version'] !== CONFIG_FILE_VERSION)
    throw new ConfigFileError('This configuration file has a version this release does not read.');
  let keys: FileKeys | undefined;
  if (Object.hasOwn(o, 'protection') || Object.hasOwn(o, 'mac')) {
    const protection = parseProtection(o['protection']);
    if (protection === undefined)
      throw new ConfigFileError('The protection parameters of the file are missing or out of bounds.');
    if (passphrase === undefined)
      throw new ConfigFileError(
        'This file is protected: give its passphrase with --passphrase-stdin or --passphrase-env NAME.',
      );
    keys = await openFileKeys(passphrase, protection);
    let ok = false;
    try {
      ok = await verifyFileMac(keys, o);
    } catch {
      ok = false;
    }
    if (!ok)
      throw new ConfigFileError(
        'Wrong passphrase, or the file was changed after it was written. Nothing was read.',
      );
  } else if (passphrase !== undefined) {
    throw new ConfigFileError(
      'A passphrase was given but the file is not protected: it may have been altered. Import it without the passphrase only if you wrote it without one.',
    );
  }
  const doc = parseConfigDocument(value);
  if (keys === undefined && doc.credentials.some((c) => c.secret !== undefined))
    throw new ConfigFileError('The file holds secrets but is not protected. Nothing was read.');
  return { doc, keys };
}

async function openSecret(keys: FileKeys, c: FileCredential, aad: string): Promise<Secret> {
  let secret: Secret;
  try {
    secret = await unseal(keys.keyring, c.secret as SealedSecret, aad);
  } catch {
    throw new ConfigFileError(
      `The secret of credential "${c.instance}/${c.name}" cannot be opened: it does not belong to this record. Nothing was changed.`,
    );
  }
  if (!CredentialCreate.shape.secret.safeParse(secret.reveal()).success)
    throw new ConfigFileError(`The secret of credential "${c.instance}/${c.name}" is not a usable secret.`);
  return secret;
}

const sameList = (a: readonly (string | number)[] = [], b: readonly (string | number)[] = []): boolean =>
  a.length === b.length && [...a].sort().join() === [...b].sort().join();

type Quotas = Readonly<Record<string, number | 'unlimited' | undefined>>;
const sameQuotas = (a: object | undefined, b: object | undefined): boolean =>
  QUOTA_FIELDS.every((f) => (a as Quotas | undefined)?.[f] === (b as Quotas | undefined)?.[f]);
/** A patch that leaves exactly the file's quotas: a field the file lacks is removed. */
const quotaPatch = (wanted: object | undefined): Record<string, number | 'unlimited' | null> =>
  Object.fromEntries(QUOTA_FIELDS.map((f) => [f, (wanted as Quotas | undefined)?.[f] ?? null]));
const quotaValue = <T extends object>(q: T | undefined): { quotas?: T } =>
  q === undefined || Object.values(q).every((v) => v === undefined)
    ? {}
    : { quotas: Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined)) as T };

const WORKSPACE_SWITCHES = ['customerData', 'accounting', 'writes', 'writesExperimental'] as const;
const GRANT_SWITCHES = ['customerData', 'accounting', 'writes'] as const;

type Mutable<T> = { -readonly [K in keyof T]: T[K] extends ReadonlyArray<infer E> ? E[] : T[K] };

async function plan(deps: AppDeps, doc: ConfigDocument, keys: FileKeys | undefined, update: boolean) {
  const { storage, keyring, random } = deps;
  const now = deps.clock.now();
  const items: PlanItem[] = [];
  const switches: string[] = [];
  const changes: Mutable<ConfigChanges> = {
    instances: [],
    credentials: [],
    workspaces: [],
    grants: [],
    secrets: [],
    workspaceUpdates: [],
    grantUpdates: [],
    audit: [],
  };
  const audit = (action: string, targetId: string, workspaceId?: string): void => {
    changes.audit.push({
      at: now,
      kind: 'admin',
      action,
      outcome: 'ok',
      targetId,
      ...(workspaceId === undefined ? {} : { workspaceId }),
    } satisfies NewAuditRecord);
  };
  const newRecordId = (prefix: string): string => newId(prefix, (n) => random.bytes(n));
  const skip = (kind: PlanItem['kind'], name: string, reason: string, fields?: string[]): void => {
    items.push({ kind, name, action: 'skip', reason, ...(fields === undefined ? {} : { fields }) });
  };

  // ---- instances: created or left alone, never changed (stored keys are sent to their address) -------------
  const instances = new Map<string, { id: string; isNew: boolean; apiBase: string; tokenUrl?: string }>();
  for (const i of doc.instances) {
    const address = { apiBase: i.apiBase, ...(i.tokenUrl === undefined ? {} : { tokenUrl: i.tokenUrl }) };
    const current = await storage.instances.byName(i.name);
    if (current !== undefined) {
      if (current.apiBase === i.apiBase && current.tokenUrl === i.tokenUrl) {
        instances.set(i.name, { id: current.id, isNew: false, ...address });
        items.push({ kind: 'instance', name: i.name, action: 'unchanged' });
      } else
        skip('instance', i.name, 'differs here; an import never changes where stored keys are sent', [
          ...(current.apiBase === i.apiBase ? [] : ['apiBase']),
          ...(current.tokenUrl === i.tokenUrl ? [] : ['tokenUrl']),
        ]);
      continue;
    }
    let normalised: string;
    try {
      normalised = await checkInstanceAddress(deps, i.apiBase);
    } catch (e) {
      if (e instanceof ApiError)
        throw new ConfigFileError(`Instance "${i.name}": ${e.message.replace(/^body /, '')}`);
      throw new ConfigFileError(`Instance "${i.name}": the address is not valid.`);
    }
    if (normalised !== i.apiBase)
      throw new ConfigFileError(`Instance "${i.name}": the address is not in its normalised form.`);
    if (i.tokenUrl !== undefined && serverTokenUrlProblems(i.tokenUrl).length > 0)
      throw new ConfigFileError(`Instance "${i.name}": the token URL is not allowed.`);
    const iid = newRecordId('ins');
    instances.set(i.name, { id: iid, isNew: true, ...address });
    changes.instances.push({ id: iid, name: i.name, ...address });
    audit('instance.create', iid);
    items.push({ kind: 'instance', name: i.name, action: 'create' });
  }

  // ---- shared credentials ----------------------------------------------------------------------------------
  const existing = new Map<string, readonly CredentialRecord[]>();
  const credentials = new Map<string, string>(); // "instance name" -> id usable by the file's workspaces
  for (const c of doc.credentials) {
    const key = `${c.instance} ${c.name}`;
    const name = `${c.instance}/${c.name}`;
    const instance = instances.get(c.instance);
    if (instance === undefined) {
      skip('credential', name, 'its instance is skipped');
      continue;
    }
    // Open every secret of the file, used or not: a record that does not belong stops the import.
    const secret =
      c.secret === undefined || keys === undefined
        ? undefined
        : await openSecret(keys, c, fileSecretAad(instance, c));
    let onInstance = existing.get(instance.id);
    if (onInstance === undefined) {
      onInstance = instance.isNew
        ? []
        : await listEvery((p) => storage.credentials.list({ ...p, instanceId: instance.id }));
      existing.set(instance.id, onInstance);
    }
    const current = onInstance.find((x) => x.name === c.name);
    if (current === undefined) {
      if (secret === undefined) {
        skip(
          'credential',
          name,
          'no secret in the file; add it with `admin credential add`, then import again',
        );
        continue;
      }
      const cid = newRecordId('crd');
      credentials.set(key, cid);
      changes.credentials.push({
        id: cid,
        instanceId: instance.id,
        name: c.name,
        role: c.role,
        authKind: c.authKind,
        ...(c.clientId === undefined ? {} : { clientId: c.clientId }),
        ...(c.shopId === undefined ? {} : { shopId: c.shopId }),
        sealed: await seal(
          keyring,
          secret.reveal(),
          credentialAad({ id: cid, instanceId: instance.id, role: c.role }),
          random,
        ),
        hint: secret.hint(),
      });
      audit('credential.create', cid);
      items.push({ kind: 'credential', name, action: 'create' });
      continue;
    }
    if (current.userId !== undefined) {
      skip('credential', name, "the name belongs to a person's own key here");
      continue;
    }
    if (current.role !== c.role) {
      skip('credential', name, 'exists with the other role', ['role']);
      continue;
    }
    credentials.set(key, current.id);
    const fixed = [
      ...(current.authKind === c.authKind ? [] : ['authKind']),
      ...(current.clientId === c.clientId ? [] : ['clientId']),
      ...(current.shopId === c.shopId ? [] : ['shopId']),
    ];
    if (fixed.length > 0) {
      skip('credential', name, 'kept as it is here; an import cannot change these', fixed);
      continue;
    }
    let differs = false;
    if (secret !== undefined) {
      try {
        differs =
          (await unseal(keyring, current.sealed, credentialAad(current))).reveal() !== secret.reveal();
      } catch {
        differs = true;
      }
    }
    if (secret === undefined || !differs) items.push({ kind: 'credential', name, action: 'unchanged' });
    else if (!update) skip('credential', name, 'exists with another secret (use --update)', ['secret']);
    else {
      changes.secrets.push({
        id: current.id,
        sealed: await seal(keyring, secret.reveal(), credentialAad(current), random),
        hint: secret.hint(),
      });
      audit('credential.replace-secret', current.id);
      items.push({ kind: 'credential', name, action: 'update', fields: ['secret'] });
    }
  }

  // ---- workspaces ------------------------------------------------------------------------------------------
  const workspaces = new Map<string, { id: string; isNew: boolean }>();
  for (const w of doc.workspaces) {
    const instance = instances.get(w.instance);
    const credentialId =
      w.credential === undefined ? undefined : credentials.get(`${w.instance} ${w.credential}`);
    if (instance === undefined || (w.credential !== undefined && credentialId === undefined)) {
      skip('workspace', w.slug, 'its instance or credential is skipped');
      continue;
    }
    const current: WorkspaceRecord | undefined = await storage.workspaces.bySlug(w.slug);
    if (current === undefined) {
      if (w.mode === 'pass-through' && !deps.config.passThrough) {
        skip('workspace', w.slug, 'pass-through workspaces are off on this server (MB_PASS_THROUGH)');
        continue;
      }
      const wid = newRecordId('wsp');
      workspaces.set(w.slug, { id: wid, isNew: true });
      changes.workspaces.push({
        id: wid,
        slug: w.slug,
        name: w.name,
        mode: w.mode,
        instanceId: instance.id,
        ...(credentialId === undefined ? {} : { credentialId }),
        role: w.role,
        groups: w.groups,
        customerData: w.customerData,
        accounting: w.accounting,
        writes: w.writes,
        writesExperimental: w.writesExperimental,
        approvalPolicy: w.approvalPolicy,
        ...(w.locale === undefined ? {} : { locale: w.locale }),
        ...quotaValue(w.quotas as WorkspaceRecord['quotas']),
      });
      for (const s of WORKSPACE_SWITCHES) if (w[s]) switches.push(`workspace ${w.slug}: ${s} on`);
      if (w.approvalPolicy === 'client') switches.push(`workspace ${w.slug}: approvalPolicy client`);
      audit('workspace.create', wid, wid);
      items.push({ kind: 'workspace', name: w.slug, action: 'create' });
      continue;
    }
    const fixed = [
      ...(current.mode === w.mode ? [] : ['mode']),
      ...(current.instanceId === instance.id ? [] : ['instance']),
      ...(current.credentialId === credentialId ? [] : ['credential']),
      ...(current.role === w.role ? [] : ['role']),
    ];
    if (fixed.length > 0) {
      skip('workspace', w.slug, 'exists and is another connection; its grants are skipped too', fixed);
      continue;
    }
    workspaces.set(w.slug, { id: current.id, isNew: false });
    const fields = [
      ...(current.name === w.name ? [] : ['name']),
      ...(sameList(current.groups, w.groups) ? [] : ['groups']),
      ...WORKSPACE_SWITCHES.filter((s) => current[s] !== w[s]),
      ...(current.approvalPolicy === w.approvalPolicy ? [] : ['approvalPolicy']),
      ...(w.locale === undefined || current.locale === w.locale ? [] : ['locale']),
      ...(sameQuotas(current.quotas, w.quotas) ? [] : ['quotas']),
    ];
    if (fields.length === 0) items.push({ kind: 'workspace', name: w.slug, action: 'unchanged' });
    else if (!update) skip('workspace', w.slug, 'exists and differs (use --update)', fields);
    else {
      changes.workspaceUpdates.push({
        id: current.id,
        patch: {
          name: w.name,
          groups: w.groups,
          customerData: w.customerData,
          accounting: w.accounting,
          writes: w.writes,
          writesExperimental: w.writesExperimental,
          approvalPolicy: w.approvalPolicy,
          ...(w.locale === undefined ? {} : { locale: w.locale }),
          ...(fields.includes('quotas') ? { quotas: quotaPatch(w.quotas) as object } : {}),
        },
      });
      for (const s of WORKSPACE_SWITCHES)
        if (w[s] && !current[s]) switches.push(`workspace ${w.slug}: ${s} on`);
      if (w.approvalPolicy === 'client' && current.approvalPolicy !== 'client')
        switches.push(`workspace ${w.slug}: approvalPolicy client`);
      audit('workspace.update', current.id, current.id);
      items.push({ kind: 'workspace', name: w.slug, action: 'update', fields });
    }
  }

  // ---- grants ----------------------------------------------------------------------------------------------
  const people = new Map<string, string | undefined>();
  for (const g of doc.grants) {
    const name = `${g.email} on ${g.workspace}`;
    const workspace = workspaces.get(g.workspace);
    if (workspace === undefined) {
      skip('grant', name, 'its workspace is skipped');
      continue;
    }
    if (!people.has(g.email)) people.set(g.email, (await storage.users.byEmail(g.email))?.id);
    const userId = people.get(g.email);
    if (userId === undefined) {
      skip('grant', name, 'nobody here has this email (add them with `admin user add`, then import again)');
      continue;
    }
    const current = workspace.isNew
      ? undefined
      : (await storage.grants.list({ workspaceId: workspace.id, userId, limit: 1 })).items[0];
    const shopIds = g.shopIds === undefined ? undefined : [...g.shopIds].sort((a, b) => a - b);
    if (current === undefined) {
      const gid = newRecordId('grt');
      changes.grants.push({
        id: gid,
        workspaceId: workspace.id,
        userId,
        groups: g.groups,
        customerData: g.customerData,
        accounting: g.accounting,
        writes: g.writes,
        ...(shopIds === undefined ? {} : { shopIds }),
        ...quotaValue(g.quotas as object | undefined),
      });
      for (const s of GRANT_SWITCHES) if (g[s]) switches.push(`grant ${name}: ${s} on`);
      audit('grant.create', gid, workspace.id);
      items.push({ kind: 'grant', name, action: 'create' });
      continue;
    }
    const fields = [
      ...(sameList(current.groups, g.groups) ? [] : ['groups']),
      ...GRANT_SWITCHES.filter((s) => current[s] !== g[s]),
      ...(sameList(current.shopIds, shopIds) ? [] : ['shopIds']),
      ...(sameQuotas(current.quotas, g.quotas) ? [] : ['quotas']),
    ];
    if (fields.length === 0) items.push({ kind: 'grant', name, action: 'unchanged' });
    else if (!update) skip('grant', name, 'exists and differs (use --update)', fields);
    else {
      changes.grantUpdates.push({
        id: current.id,
        patch: {
          groups: g.groups,
          customerData: g.customerData,
          accounting: g.accounting,
          writes: g.writes,
          shopIds: shopIds ?? null,
          ...(fields.includes('quotas') ? { quotas: quotaPatch(g.quotas) as object } : {}),
        },
      });
      for (const s of GRANT_SWITCHES) if (g[s] && !current[s]) switches.push(`grant ${name}: ${s} on`);
      audit('grant.update', current.id, workspace.id);
      items.push({ kind: 'grant', name, action: 'update', fields });
    }
  }
  changes.audit.unshift({ at: now, kind: 'admin', action: 'config.import', outcome: 'ok' });
  return { items, switches, changes };
}

/** Dry run unless `apply`. Applying is all or nothing. */
export async function importConfig(
  deps: AppDeps,
  text: string,
  options: ImportOptions = {},
): Promise<ImportPlan> {
  const { doc, keys } = await read(text, options.passphrase);
  const { items, switches, changes } = await plan(deps, doc, keys, options.update === true);
  const result = { items, switches, authenticated: keys !== undefined };
  if (options.apply !== true) return { ...result, applied: false };
  if (switches.length > 0 && options.allowSwitches !== true)
    throw new ConfigFileError(
      `The file would turn on ${switches.length} data or write switch(es), so nothing was changed. Review them with a dry run, then add --allow-switches.`,
    );
  if (items.some((i) => i.action === 'create' || i.action === 'update'))
    await deps.storage.config.apply(changes, deps.clock.now());
  return { ...result, applied: true };
}
