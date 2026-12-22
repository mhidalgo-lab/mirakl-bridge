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
  effectiveQuotas,
  type GrantQuotaSettings,
  type GrantRecord,
  type InstanceRecord,
  type NewAuditRecord,
  newId,
  QUOTA_FIELDS,
  type QuotaSettings,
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
  /** What a new record would be. */
  readonly values?: Readonly<Record<string, unknown>>;
  /** What differs, as it is here and as the file has it. */
  readonly changes?: readonly FieldChange[];
}

export interface FieldChange {
  readonly field: string;
  readonly from: unknown;
  readonly to: unknown;
}

export interface ImportPlan {
  readonly items: readonly PlanItem[];
  /** Data and write switches the file would turn on; applying them needs `allowSwitches`. */
  readonly switches: readonly string[];
  /** Other ways the file gives more access than there is now; applying them needs `allowWiderAccess`. */
  readonly wider: readonly string[];
  /** False: the file has no passphrase protection, so nothing proves who wrote it. */
  readonly authenticated: boolean;
  readonly applied: boolean;
}

export interface ImportOptions {
  readonly passphrase?: string;
  readonly apply?: boolean;
  readonly update?: boolean;
  readonly allowSwitches?: boolean;
  readonly allowWiderAccess?: boolean;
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
/** The file writes every figure; `unset` (no limit, or "follow the workspace") is stored as nothing. */
const storedQuotas = <T extends object>(
  file: Readonly<Record<string, number | string>>,
  unset: 'unlimited' | 'workspace',
): T | undefined => {
  const entries = Object.entries(file).filter(([, v]) => v !== unset);
  return entries.length === 0 ? undefined : (Object.fromEntries(entries) as T);
};
const quotaValue = <T extends object>(q: T | undefined): { quotas?: T } =>
  q === undefined ? {} : { quotas: q };

const added = (now: readonly string[], then: readonly string[]): string[] =>
  then.filter((g) => !now.includes(g));
/** Fields whose figure in effect goes up or away. */
const raised = (now: QuotaSettings, then: QuotaSettings): string[] =>
  QUOTA_FIELDS.filter((f) => {
    const before = now[f];
    const after = then[f];
    return before !== undefined && (after === undefined || after > before);
  });
const shopsWiden = (now: readonly number[] | undefined, then: readonly number[] | undefined): boolean =>
  now !== undefined && (then === undefined || then.some((s) => !now.includes(s)));

/** `from` and `to` of each differing field, taken from the record here and the one the file asks for. */
function compare(
  fields: readonly string[],
  current: object,
  wanted: object,
  absent: Readonly<Record<string, unknown>>,
): FieldChange[] {
  const at = (o: object, f: string): unknown => (o as Record<string, unknown>)[f] ?? absent[f] ?? 'none';
  return fields.map((field) => ({ field, from: at(current, field), to: at(wanted, field) }));
}

const WORKSPACE_SWITCHES = ['customerData', 'accounting', 'writes', 'writesExperimental'] as const;
const GRANT_SWITCHES = ['customerData', 'accounting', 'writes'] as const;

type Mutable<T> = { -readonly [K in keyof T]: T[K] extends ReadonlyArray<infer E> ? E[] : T[K] };

async function plan(deps: AppDeps, doc: ConfigDocument, keys: FileKeys | undefined, update: boolean) {
  const { storage, keyring, random } = deps;
  const now = deps.clock.now();
  const items: PlanItem[] = [];
  const switches: string[] = [];
  const wider: string[] = [];
  const expect = {
    instances: [] as InstanceRecord[],
    credentials: [] as CredentialRecord[],
    workspaces: [] as WorkspaceRecord[],
    grants: [] as GrantRecord[],
    users: [] as Array<{ id: string; email: string }>,
  };
  const changes: Mutable<ConfigChanges> = {
    instances: [],
    credentials: [],
    workspaces: [],
    grants: [],
    secrets: [],
    workspaceUpdates: [],
    grantUpdates: [],
    audit: [],
    expect,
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
  const skip = (
    kind: PlanItem['kind'],
    name: string,
    reason: string,
    fields?: string[],
    differences?: FieldChange[],
  ): void => {
    items.push({
      kind,
      name,
      action: 'skip',
      reason,
      ...(fields === undefined ? {} : { fields }),
      ...(differences === undefined ? {} : { changes: differences }),
    });
  };

  // ---- instances: created or left alone, never changed (stored keys are sent to their address) -------------
  const instances = new Map<string, { id: string; isNew: boolean; apiBase: string; tokenUrl?: string }>();
  for (const i of doc.instances) {
    const address = { apiBase: i.apiBase, ...(i.tokenUrl === undefined ? {} : { tokenUrl: i.tokenUrl }) };
    const current = await storage.instances.byName(i.name);
    if (current !== undefined) {
      expect.instances.push(current);
      if (current.apiBase === i.apiBase && current.tokenUrl === i.tokenUrl) {
        instances.set(i.name, { id: current.id, isNew: false, ...address });
        items.push({ kind: 'instance', name: i.name, action: 'unchanged' });
      } else {
        const fields = [
          ...(current.apiBase === i.apiBase ? [] : ['apiBase']),
          ...(current.tokenUrl === i.tokenUrl ? [] : ['tokenUrl']),
        ];
        skip(
          'instance',
          i.name,
          'differs here; an import never changes where stored keys are sent',
          fields,
          compare(fields, current, i, { tokenUrl: 'default' }),
        );
      }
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
    items.push({
      kind: 'instance',
      name: i.name,
      action: 'create',
      values: { apiBase: i.apiBase, tokenUrl: i.tokenUrl ?? 'default' },
    });
  }

  // ---- shared credentials ----------------------------------------------------------------------------------
  const existing = new Map<string, readonly CredentialRecord[]>();
  // "instance name" -> the credential the file's workspaces may use
  const credentials = new Map<string, { id: string; existing: boolean }>();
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
      credentials.set(key, { id: cid, existing: false });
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
      items.push({
        kind: 'credential',
        name,
        action: 'create',
        values: {
          instance: c.instance,
          apiBase: instance.apiBase,
          role: c.role,
          authKind: c.authKind,
          ...(c.clientId === undefined ? {} : { clientId: c.clientId }),
          ...(c.shopId === undefined ? {} : { shopId: c.shopId }),
          secret: secret.hint(),
        },
      });
      continue;
    }
    if (current.userId !== undefined) {
      skip('credential', name, "the name belongs to a person's own key here");
      continue;
    }
    expect.credentials.push(current);
    // What depends on a skipped credential is skipped with it: only a matching one is handed to the workspaces.
    const fixed = (['role', 'authKind', 'clientId', 'shopId'] as const).filter((f) => current[f] !== c[f]);
    if (fixed.length > 0) {
      skip(
        'credential',
        name,
        'differs here and an import cannot change it; what depends on it is skipped',
        fixed,
        compare(fixed, current, c, {}),
      );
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
    if (secret === undefined || !differs) {
      credentials.set(key, { id: current.id, existing: true });
      items.push({ kind: 'credential', name, action: 'unchanged' });
      continue;
    }
    const hints = [{ field: 'secret', from: current.hint, to: secret.hint() }];
    if (!update) {
      skip(
        'credential',
        name,
        'exists with another secret (use --update); what depends on it is skipped',
        ['secret'],
        hints,
      );
      continue;
    }
    credentials.set(key, { id: current.id, existing: true });
    changes.secrets.push({
      id: current.id,
      sealed: await seal(keyring, secret.reveal(), credentialAad(current), random),
      hint: secret.hint(),
    });
    audit('credential.replace-secret', current.id);
    items.push({ kind: 'credential', name, action: 'update', fields: ['secret'], changes: hints });
  }

  // ---- workspaces ------------------------------------------------------------------------------------------
  /** `quotas`: the workspace's as they will be; `before`: as they are. `stored`: it lends an existing credential. */
  const workspaces = new Map<
    string,
    {
      id: string;
      isNew: boolean;
      role: string;
      stored: boolean;
      before: QuotaSettings;
      quotas: QuotaSettings;
    }
  >();
  for (const w of doc.workspaces) {
    const instance = instances.get(w.instance);
    const credential =
      w.credential === undefined ? undefined : credentials.get(`${w.instance} ${w.credential}`);
    const credentialId = credential?.id;
    const quotas = storedQuotas<QuotaSettings>(w.quotas, 'unlimited');
    if (instance === undefined || (w.credential !== undefined && credential === undefined)) {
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
      workspaces.set(w.slug, {
        id: wid,
        isNew: true,
        role: w.role,
        stored: false,
        before: quotas ?? {},
        quotas: quotas ?? {},
      });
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
        ...quotaValue(quotas),
      });
      for (const s of WORKSPACE_SWITCHES) if (w[s]) switches.push(`workspace ${w.slug}: ${s} on`);
      if (w.approvalPolicy === 'client') switches.push(`workspace ${w.slug}: approvalPolicy client`);
      if (credential?.existing)
        wider.push(
          `workspace ${w.slug}: new, on the credential ${w.instance}/${w.credential} of this server`,
        );
      audit('workspace.create', wid, wid);
      items.push({
        kind: 'workspace',
        name: w.slug,
        action: 'create',
        values: {
          name: w.name,
          mode: w.mode,
          instance: w.instance,
          apiBase: instance.apiBase,
          credential: w.credential ?? 'none',
          role: w.role,
          groups: w.groups,
          customerData: w.customerData,
          accounting: w.accounting,
          writes: w.writes,
          writesExperimental: w.writesExperimental,
          approvalPolicy: w.approvalPolicy,
          locale: w.locale ?? 'none',
          quotas: w.quotas,
        },
      });
      continue;
    }
    expect.workspaces.push(current);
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
    const fields = [
      ...(current.name === w.name ? [] : ['name']),
      ...(sameList(current.groups, w.groups) ? [] : ['groups']),
      ...WORKSPACE_SWITCHES.filter((s) => current[s] !== w[s]),
      ...(current.approvalPolicy === w.approvalPolicy ? [] : ['approvalPolicy']),
      ...(w.locale === undefined || current.locale === w.locale ? [] : ['locale']),
      ...(sameQuotas(current.quotas, quotas) ? [] : ['quotas']),
    ];
    const differences = compare(fields, current, { ...w, quotas }, { quotas: 'none', locale: 'none' });
    workspaces.set(w.slug, {
      id: current.id,
      isNew: false,
      role: w.role,
      stored: w.mode === 'stored',
      before: current.quotas ?? {},
      quotas: (update ? quotas : current.quotas) ?? {},
    });
    if (fields.length === 0) items.push({ kind: 'workspace', name: w.slug, action: 'unchanged' });
    else if (!update) skip('workspace', w.slug, 'exists and differs (use --update)', fields, differences);
    else {
      const groups = added(current.groups, w.groups);
      if (groups.length > 0) wider.push(`workspace ${w.slug}: more groups (${groups.join(', ')})`);
      const limits = raised(current.quotas ?? {}, quotas ?? {});
      if (limits.length > 0)
        wider.push(`workspace ${w.slug}: quota raised or removed (${limits.join(', ')})`);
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
          ...(fields.includes('quotas') ? { quotas: quotaPatch(quotas) as object } : {}),
        },
      });
      for (const s of WORKSPACE_SWITCHES)
        if (w[s] && !current[s]) switches.push(`workspace ${w.slug}: ${s} on`);
      if (w.approvalPolicy === 'client' && current.approvalPolicy !== 'client')
        switches.push(`workspace ${w.slug}: approvalPolicy client`);
      audit('workspace.update', current.id, current.id);
      items.push({ kind: 'workspace', name: w.slug, action: 'update', fields, changes: differences });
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
    const shopIds =
      g.shopIds === undefined || g.shopIds === 'all' ? undefined : [...g.shopIds].sort((a, b) => a - b);
    const quotas = storedQuotas<GrantQuotaSettings>(g.quotas, 'workspace');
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
        ...quotaValue(quotas),
      });
      expect.users.push({ id: userId, email: g.email });
      for (const s of GRANT_SWITCHES) if (g[s]) switches.push(`grant ${name}: ${s} on`);
      if (g.shopIds === 'all') wider.push(`grant ${name}: new, for all shops`);
      if (workspace.stored) wider.push(`grant ${name}: new, on a workspace with a credential of this server`);
      audit('grant.create', gid, workspace.id);
      items.push({
        kind: 'grant',
        name,
        action: 'create',
        values: {
          groups: g.groups,
          ...(g.shopIds === undefined ? {} : { shops: g.shopIds }),
          customerData: g.customerData,
          accounting: g.accounting,
          writes: g.writes,
          quotas: g.quotas,
        },
      });
      continue;
    }
    expect.grants.push(current);
    const fields = [
      ...(sameList(current.groups, g.groups) ? [] : ['groups']),
      ...GRANT_SWITCHES.filter((s) => current[s] !== g[s]),
      ...(sameList(current.shopIds, shopIds) ? [] : ['shopIds']),
      ...(sameQuotas(current.quotas, quotas) ? [] : ['quotas']),
    ];
    const differences = compare(
      fields,
      current,
      { ...g, shopIds, quotas },
      {
        shopIds: 'all',
        quotas: "the workspace's",
      },
    );
    if (fields.length === 0) items.push({ kind: 'grant', name, action: 'unchanged' });
    else if (!update) skip('grant', name, 'exists and differs (use --update)', fields, differences);
    else {
      const groups = added(current.groups, g.groups);
      if (groups.length > 0) wider.push(`grant ${name}: more groups (${groups.join(', ')})`);
      if (workspace.role === 'operator' && shopsWiden(current.shopIds, shopIds))
        wider.push(`grant ${name}: more shops (${shopIds === undefined ? 'all' : shopIds.join(', ')})`);
      const limits = raised(
        effectiveQuotas(workspace.before, current.quotas),
        effectiveQuotas(workspace.quotas, quotas),
      );
      if (limits.length > 0) wider.push(`grant ${name}: quota raised or removed (${limits.join(', ')})`);
      changes.grantUpdates.push({
        id: current.id,
        patch: {
          groups: g.groups,
          customerData: g.customerData,
          accounting: g.accounting,
          writes: g.writes,
          shopIds: shopIds ?? null,
          ...(fields.includes('quotas') ? { quotas: quotaPatch(quotas) as object } : {}),
        },
      });
      for (const s of GRANT_SWITCHES) if (g[s] && !current[s]) switches.push(`grant ${name}: ${s} on`);
      audit('grant.update', current.id, workspace.id);
      items.push({ kind: 'grant', name, action: 'update', fields, changes: differences });
    }
  }
  changes.audit.unshift({ at: now, kind: 'admin', action: 'config.import', outcome: 'ok' });
  return { items, switches, wider, changes };
}

/** Dry run unless `apply`. Applying is all or nothing. */
export async function importConfig(
  deps: AppDeps,
  text: string,
  options: ImportOptions = {},
): Promise<ImportPlan> {
  const { doc, keys } = await read(text, options.passphrase);
  const { items, switches, wider, changes } = await plan(deps, doc, keys, options.update === true);
  const result = { items, switches, wider, authenticated: keys !== undefined };
  if (options.apply !== true) return { ...result, applied: false };
  const refusals = [
    ...(switches.length > 0 && options.allowSwitches !== true
      ? ['It would turn on data or write switches (--allow-switches):', ...switches.map((x) => `  ${x}`)]
      : []),
    ...(wider.length > 0 && options.allowWiderAccess !== true
      ? ['It would give more access (--allow-wider-access):', ...wider.map((x) => `  ${x}`)]
      : []),
  ];
  if (refusals.length > 0)
    throw new ConfigFileError(
      `Nothing was changed. Review the file with a dry run, then add the flags it needs.\n${refusals.join('\n')}`,
    );
  if (items.some((i) => i.action === 'create' || i.action === 'update'))
    await deps.storage.config.apply(changes, deps.clock.now());
  return { ...result, applied: true };
}
