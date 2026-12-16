// SPDX-License-Identifier: Apache-2.0
// /credentials. Secrets arrive only in the bodies of POST /credentials and PUT /credentials/:id/secret. They are wrapped
// in `Secret` at once, sealed with the credential id, probed against the instance (P2-13) and never shown again: the
// API returns the last four characters (`hint`) and what the probe found (`validation`).
import { credentialAad, ROTATION_STATUS_KEY, seal, unseal } from '@mirakl-bridge/auth';
import {
  type Connection,
  DEFAULT_TOKEN_URL,
  ErrorCode,
  makeConnection,
  probeCredential,
  Secret,
} from '@mirakl-bridge/core';
import {
  type CredentialRecord,
  type CredentialValidation,
  type InstanceRecord,
  newId,
} from '@mirakl-bridge/storage';
import type { z } from 'zod';
import { toolContext } from '../services.ts';
import { listBody, pageRequest, type Req, type Router } from './api.ts';
import { ApiError, conflict, invalid, notFound } from './errors.ts';
import type { OpContext } from './ops.ts';
import { CredentialCreate, CredentialQuery, SecretReplace } from './schemas.ts';
import { credentialView } from './views.ts';

interface Declared {
  readonly name: string;
  readonly role: 'operator' | 'seller';
  readonly authKind: 'api-key' | 'bearer' | 'oauth2';
  readonly clientId?: string | undefined;
  readonly shopId?: number | undefined;
}

export function connectionFor(
  instance: InstanceRecord,
  d: Declared,
  secret: Secret,
  credentialId: string,
): Connection {
  try {
    const conn = makeConnection({
      name: d.name,
      apiBase: instance.apiBase,
      role: d.role,
      auth:
        d.authKind === 'oauth2'
          ? {
              kind: 'oauth2',
              clientId: d.clientId ?? '',
              clientSecret: secret,
              tokenUrl: instance.tokenUrl ?? DEFAULT_TOKEN_URL,
            }
          : { kind: d.authKind, secret },
      ...(d.shopId === undefined ? {} : { shopId: d.shopId }),
    });
    // The id the limiter pool and token cache use for this credential (never the secret).
    return { ...conn, credentialId };
  } catch (e) {
    throw invalid('credential', e instanceof Error ? e.message : 'is not valid');
  }
}

export async function probe(
  q: Pick<Req, 'deps' | 'services' | 'requestId'>,
  conn: Connection,
): Promise<CredentialValidation> {
  const cache = q.services.tokenCache;
  cache.delete(conn.credentialId); // never answer with a token of an older secret
  try {
    const result = await probeCredential(
      toolContext(q.deps, q.services, [conn], { requestId: q.requestId }),
      conn,
    );
    return {
      checkedAt: result.checkedAt,
      status: result.status,
      ...(result.detectedRole === undefined ? {} : { detectedRole: result.detectedRole }),
      ...(result.shopId === undefined ? {} : { shopId: result.shopId }),
      ...(result.errorCode === undefined ? {} : { errorCode: result.errorCode }),
    };
  } finally {
    cache.delete(conn.credentialId);
  }
}

/** A key that does not authenticate, or authenticates as the other role, is not stored (P2-13). */
export function refuseUnusable(declared: 'operator' | 'seller', v: CredentialValidation): void {
  if (v.status === 'mismatch') {
    const shop = v.detectedRole === 'seller';
    throw new ApiError(
      422,
      ErrorCode.RoleUnsupported,
      `This credential works as ${shop ? 'a shop (seller)' : 'an operator'} key, not as ${declared}.`,
      {
        hint: shop
          ? 'This key is a shop key; create it with role "seller".'
          : 'This key is an operator key; create it with role "operator".',
      },
    );
  }
  if (v.status === 'failed')
    throw new ApiError(422, ErrorCode.UpstreamAuth, 'The instance did not accept this credential.', {
      hint: 'Check the key, that it is for this instance, and its role; then send it again. Nothing was stored.',
    });
}

async function instanceOf(q: OpContext, id: string): Promise<InstanceRecord> {
  const instance = await q.deps.storage.instances.get(id);
  if (instance === undefined) throw invalid('instanceId', 'no instance has that id');
  return instance;
}

const declaredOf = (c: CredentialRecord): Declared => ({
  name: c.name,
  role: c.role,
  authKind: c.authKind,
  clientId: c.clientId,
  shopId: c.shopId,
});

export async function open(q: OpContext, c: CredentialRecord): Promise<Secret> {
  try {
    return await unseal(q.deps.keyring, c.sealed, credentialAad(c));
  } catch {
    throw new ApiError(
      500,
      ErrorCode.Internal,
      `The stored secret could not be opened. Reference: ${q.requestId}.`,
      {
        hint: 'Check MB_MASTER_KEY (and MB_MASTER_KEY_PREVIOUS during rotation), or replace the secret.',
      },
    );
  }
}

/** A shared credential by id; a personal key (ADR-0022) is "not found" here: it has its own routes. */
async function sharedCredential(q: OpContext, id: string): Promise<CredentialRecord> {
  const c = await q.deps.storage.credentials.get(id);
  if (c === undefined || c.userId !== undefined) throw notFound('credential');
  return c;
}

/** Creates a credential (owner only): seals, probes and refuses a key that does not work as declared. Never returns the secret. */
export async function createCredential(
  q: OpContext,
  body: z.output<typeof CredentialCreate>,
): Promise<CredentialRecord> {
  const { storage, keyring, random } = q.deps;
  q.requireOwner('create credentials');
  const instance = await instanceOf(q, body.instanceId);
  const id = newId('crd');
  const secret = new Secret(body.secret);
  const conn = connectionFor(instance, body, secret, id);
  const sealed = await seal(
    keyring,
    secret.reveal(),
    credentialAad({ id, instanceId: instance.id, role: body.role }),
    random,
  );
  const validation = await probe(q, conn);
  refuseUnusable(body.role, validation);
  // A shop key's own shop is in `validation.shopId`. `shopId` on the record is only what the admin chose: it is for
  // a seller user with several shops, and stays unset otherwise.
  return storage.credentials.create(
    {
      id,
      instanceId: instance.id,
      name: body.name,
      role: body.role,
      authKind: body.authKind,
      ...(body.clientId === undefined ? {} : { clientId: body.clientId }),
      sealed,
      hint: secret.hint(),
      ...(body.shopId === undefined ? {} : { shopId: body.shopId }),
      validation,
    },
    q.now,
    { audit: q.audit({ targetId: id }) },
  );
}

/** Replaces the secret of a credential (owner only), probing it first like a new one. */
export async function replaceSecret(
  q: OpContext,
  id: string,
  body: z.output<typeof SecretReplace>,
): Promise<CredentialRecord> {
  const { storage, keyring, random } = q.deps;
  q.requireOwner('replace secrets');
  const current = await sharedCredential(q, id);
  const instance = await storage.instances.get(current.instanceId);
  if (instance === undefined) throw notFound('instance');
  const secret = new Secret(body.secret);
  const conn = connectionFor(instance, declaredOf(current), secret, id);
  const sealed = await seal(keyring, secret.reveal(), credentialAad(current), random);
  const validation = await probe(q, conn);
  refuseUnusable(current.role, validation);
  await storage.credentials.updateSealed(
    id,
    sealed,
    { hint: secret.hint(), validation },
    { audit: q.audit({ targetId: id }) },
  );
  const updated = await storage.credentials.get(id);
  if (updated === undefined) throw notFound('credential');
  return updated;
}

/** Probes the stored secret again and records what was found (admins and owners). */
export async function validateCredential(q: OpContext, id: string): Promise<CredentialRecord> {
  const { storage } = q.deps;
  const current = await sharedCredential(q, id);
  const instance = await storage.instances.get(current.instanceId);
  if (instance === undefined) throw notFound('instance');
  const conn = connectionFor(instance, declaredOf(current), await open(q, current), id);
  const validation = await probe(q, conn);
  // The probe took a while. Only the validation is written, and only while the sealed secret is still the one that
  // was probed (one statement): a PUT /secret in between is never reverted, and its own validation is not replaced.
  const applied = await storage.credentials.setValidation(id, validation, {
    expect: current.sealed,
    audit: q.audit({ targetId: id }),
  });
  if (!applied) throw conflict('The credential changed while it was being checked.', 'Validate it again.');
  return { ...current, validation };
}

/** Deletes a credential (owner only); storage refuses while a workspace uses it. */
export async function deleteCredential(q: OpContext, id: string): Promise<void> {
  const { storage } = q.deps;
  q.requireOwner('delete credentials');
  await sharedCredential(q, id);
  await storage.credentials.delete(id, { audit: q.audit({ targetId: id }) });
}

export function credentialRoutes(r: Router): void {
  const { storage, keyring } = r.deps;

  r.route('GET', '/credentials', {}, async (q) => {
    const f = q.query(CredentialQuery);
    const page = await storage.credentials.listShared({
      ...pageRequest(f),
      ...(f.instanceId === undefined ? {} : { instanceId: f.instanceId }),
    });
    return { body: listBody(page, credentialView) };
  });

  // Which master key versions this server holds and what the scheduled rotation (Worker) last recorded: ids, labels and
  // codes only (ADR-0021). `rotation` is null when no rotation was ever recorded (the `serve` command rotates by hand).
  r.route('GET', '/key-rotation', {}, async () => {
    const text = await storage.settings.get(ROTATION_STATUS_KEY);
    let rotation: unknown = null;
    if (text !== undefined) {
      try {
        rotation = JSON.parse(text);
      } catch {
        rotation = null;
      }
    }
    const onOtherVersion = await storage.credentials.countNotWrappedWith(keyring.current.version);
    return {
      body: {
        currentVersion: keyring.current.version,
        knownVersions: keyring.versions(),
        onOtherVersion,
        rotation,
      },
    };
  });

  r.route('GET', '/credentials/:id', {}, async (q) => {
    const c = await storage.credentials.get(q.id('credential'));
    if (c === undefined || c.userId !== undefined) throw notFound('credential');
    return { body: credentialView(c) };
  });

  r.route('POST', '/credentials', { action: 'credential.create', ownerOnly: true }, async (q) => {
    const body = await q.body(CredentialCreate);
    return { status: 201, body: credentialView(await createCredential(q, body)) };
  });

  r.route(
    'PUT',
    '/credentials/:id/secret',
    { action: 'credential.replace-secret', ownerOnly: true },
    async (q) => {
      const id = q.id('credential');
      const body = await q.body(SecretReplace);
      return { body: credentialView(await replaceSecret(q, id, body)) };
    },
  );

  r.route('POST', '/credentials/:id/validate', { action: 'credential.validate' }, async (q) => {
    return { body: credentialView(await validateCredential(q, q.id('credential'))) };
  });

  r.route('DELETE', '/credentials/:id', { action: 'credential.delete', ownerOnly: true }, async (q) => {
    await deleteCredential(q, q.id('credential'));
    return {};
  });
}
