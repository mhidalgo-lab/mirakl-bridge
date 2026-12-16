// SPDX-License-Identifier: Apache-2.0
// Personal keys (ADR-0022, P4-07): a person's own Mirakl key for a `personal` workspace. One operation each for storing
// and deleting, called by the admin API (`PUT|DELETE /workspaces/:id/grants/:user/key`) and by the panel (`/account/keys`),
// so the rules live once:
//  - only for a workspace in `personal` mode where the person has a grant;
//  - the instance and the role are the workspace's, never the caller's choice;
//  - the secret is sealed with the credential id as associated data, probed on save (P2-13) and refused unless it
//    authenticates with the workspace's role (nothing is stored then);
//  - replace = new credential, grant repointed, old credential deleted, in one batch with the audit row;
//  - at most one key per person and workspace and at most 20 per person.
import { credentialAad, seal } from '@mirakl-bridge/auth';
import { ErrorCode, Secret, type SharedServices } from '@mirakl-bridge/core';
import {
  type CredentialRecord,
  type GrantRecord,
  type NewAuditRecord,
  newId,
  type WorkspaceRecord,
} from '@mirakl-bridge/storage';
import type { AppDeps } from '../deps.ts';
import type { Router } from './api.ts';
import { connectionFor, probe, refuseUnusable } from './credentials.ts';
import { ApiError, conflict, invalid, isStorageError, notFound } from './errors.ts';
import { SecretReplace } from './schemas.ts';
import { credentialView } from './views.ts';

/** At most this many personal keys per person (ADR-0022). */
export const MAX_PERSONAL_KEYS_PER_USER = 20;
/** Probes of a person's own key (each is an upstream request): this many per window and person (review A4). */
export const KEY_PROBES_PER_WINDOW = 10;
export const KEY_PROBE_WINDOW_MS = 10 * 60_000;

export interface PersonalKeyContext {
  readonly deps: AppDeps;
  readonly services: SharedServices;
  readonly requestId: string;
  readonly now: number;
}

/** The audit row of this change (outcome ok); the caller fills who acted. */
export type PersonalKeyAudit = (extra: { targetId: string; workspaceId: string }) => NewAuditRecord;

interface Found {
  readonly workspace: WorkspaceRecord;
  readonly grant: GrantRecord;
}

async function find(ctx: PersonalKeyContext, workspaceId: string, userId: string): Promise<Found> {
  const { storage } = ctx.deps;
  const workspace = await storage.workspaces.get(workspaceId);
  if (workspace === undefined) throw notFound('workspace');
  if (workspace.mode !== 'personal')
    throw invalid(
      'workspaceId',
      'is not a personal workspace',
      'Only a workspace in personal mode holds keys of people.',
    );
  const grants = await storage.grants.list({ workspaceId, userId, limit: 1 });
  const grant = grants.items[0];
  if (grant === undefined)
    throw invalid('userId', 'the user has no grant on that workspace', 'Create a grant first.');
  return { workspace, grant };
}

/** Stores or replaces the person's key. Returns the new credential record (never the secret). */
export async function storePersonalKey(
  ctx: PersonalKeyContext,
  input: { workspaceId: string; userId: string; secret: string },
  audit: PersonalKeyAudit,
): Promise<CredentialRecord> {
  const { storage, keyring, random } = ctx.deps;
  const { workspace, grant } = await find(ctx, input.workspaceId, input.userId);
  const instance = await storage.instances.get(workspace.instanceId);
  if (instance === undefined) throw notFound('instance');
  // Before any upstream request: a person cannot use this path to make the server probe without end.
  const hit = await storage.limits.hit(
    `pkp:${input.userId}`,
    KEY_PROBES_PER_WINDOW,
    KEY_PROBE_WINDOW_MS,
    ctx.now,
  );
  if (!hit.allowed) {
    const wait = Math.max(1, Math.ceil((hit.resetAt - ctx.now) / 1000));
    throw new ApiError(
      429,
      ErrorCode.RateLimited,
      `At most ${KEY_PROBES_PER_WINDOW} keys can be checked per person in ${KEY_PROBE_WINDOW_MS / 60_000} minutes.`,
      { hint: `Retry in ${wait} seconds.`, retryAfterSeconds: wait },
    );
  }
  // The secret is wrapped at once; nothing below puts its text anywhere but the sealed value.
  const secret = new Secret(input.secret);
  const id = newId('crd');
  const name = `personal-${id.slice(4, 16)}`;
  const authKind = workspace.role === 'seller' ? 'api-key' : 'bearer';
  const conn = connectionFor(instance, { name, role: workspace.role, authKind }, secret, id);
  const sealed = await seal(
    keyring,
    secret.reveal(),
    credentialAad({ id, instanceId: instance.id, role: workspace.role }),
    random,
  );
  const validation = await probe(ctx, conn);
  refuseUnusable(workspace.role, validation);
  try {
    return await storage.personalKeys.set(
      {
        grantId: grant.id,
        userId: input.userId,
        workspaceId: workspace.id,
        instanceId: instance.id,
        role: workspace.role,
        ...(grant.credentialId === undefined ? {} : { replaces: grant.credentialId }),
        maxPerUser: MAX_PERSONAL_KEYS_PER_USER,
        credential: { id, name, authKind, sealed, hint: secret.hint(), validation },
      },
      ctx.now,
      { audit: audit({ targetId: id, workspaceId: workspace.id }) },
    );
  } catch (e) {
    if (isStorageError(e) && e.code === 'conflict')
      throw conflict(
        `The key could not be stored: the grant changed meanwhile, or this person already holds ${MAX_PERSONAL_KEYS_PER_USER} personal keys.`,
        'Reload and try again, or delete a key that is no longer used.',
      );
    throw e;
  }
}

/** Deletes the person's key for the workspace. */
export async function deletePersonalKey(
  ctx: PersonalKeyContext,
  input: { workspaceId: string; userId: string },
  audit: PersonalKeyAudit,
): Promise<void> {
  const { workspace, grant } = await find(ctx, input.workspaceId, input.userId);
  if (grant.credentialId === undefined) throw notFound('personal key');
  const done = await ctx.deps.storage.personalKeys.remove(grant.id, input.userId, {
    audit: audit({ targetId: grant.credentialId, workspaceId: workspace.id }),
  });
  if (!done)
    throw new ApiError(409, 'MB_CONFLICT', 'The key changed meanwhile.', { hint: 'Reload and retry.' });
}

export function personalKeyRoutes(r: Router): void {
  r.route('PUT', '/workspaces/:id/grants/:user/key', { action: 'personal-key.set' }, async (q) => {
    const workspaceId = q.id('workspace');
    const userId = q.id('user', 'user');
    const body = await q.body(SecretReplace);
    const key = await storePersonalKey(q, { workspaceId, userId, secret: body.secret }, (extra) =>
      q.audit(extra),
    );
    return { status: 200, body: credentialView(key) };
  });

  r.route('DELETE', '/workspaces/:id/grants/:user/key', { action: 'personal-key.delete' }, async (q) => {
    await deletePersonalKey(q, { workspaceId: q.id('workspace'), userId: q.id('user', 'user') }, (extra) =>
      q.audit(extra),
    );
    return {};
  });
}
