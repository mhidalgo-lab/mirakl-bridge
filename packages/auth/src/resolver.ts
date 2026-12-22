// SPDX-License-Identifier: Apache-2.0
// The effective-permission resolver (P2-04, ADR-0018): one AccessRow (workspace, grant, credential, instance, token,
// user, read in one storage round trip) becomes the connection a request uses and the tools it may see.
// Effective = workspace ∩ grant: groups intersect, a data switch is on only when both allow it, and a shop allowlist
// exists only on operator workspaces. Anything inconsistent is refused here (`ResolveError`), never guessed at.
import {
  type Connection,
  type ConnectionAuth,
  DEFAULT_TOKEN_URL,
  isConnectionName,
  makeConnection,
  Secret,
  TOOL_GROUPS,
  type ToolGroup,
} from '@mirakl-bridge/core';
import type { AccessRow } from '@mirakl-bridge/storage';
import { credentialAad } from './aad.ts';
import type { Keyring } from './keyring.ts';
import { unseal } from './seal.ts';
import { isLive } from './tokens.ts';

export interface ResolvedAccess {
  readonly connection: Connection;
  /**
   * Tool groups the caller may use, in catalogue order. `accounting` only when its switch is on; `writes` only when
   * every write switch is on (`writes`), never because a stored list names it.
   */
  readonly groups: readonly ToolGroup[];
  /** The grant narrows the caller to a shop allowlist: tools that cannot be narrowed are not offered. */
  readonly shopScoped: boolean;
  readonly userId: string;
  readonly tokenId: string;
  readonly workspaceId: string;
  /** The workspace runs in pass-through mode: the connection's credential is the caller's own key. */
  readonly passThrough: boolean;
  /**
   * Every write switch is on for this caller (ADR-0024): the deployment (`MB_WRITES` and `MB_WRITES_EXPERIMENTAL`), the
   * workspace (`writes` and `writesExperimental`), the grant and the token. The connection carries `writes: true` then.
   */
  readonly writes: boolean;
  /** Where a person approves this caller's writes (the workspace's policy); meaningful when `writes` is on. */
  readonly approvalPolicy: 'panel' | 'client';
}

export type ResolveErrorCode =
  | 'token-not-live'
  | 'user-disabled'
  | 'wrong-workspace'
  | 'missing-credential'
  | 'missing-personal-key'
  | 'missing-pass-through-key'
  | 'role-mismatch'
  | 'seller-allowlist'
  | 'invalid-connection';

/** A row that cannot become a connection. Messages name our own fields and never carry a secret or a request value. */
export class ResolveError extends Error {
  readonly code: ResolveErrorCode;
  constructor(code: ResolveErrorCode, message: string) {
    super(message);
    this.name = 'ResolveError';
    this.code = code;
  }
}

export interface ResolveOptions {
  /** Pass-through workspaces: the caller's own key for this request. Wrapped in `Secret` by the caller already. */
  readonly passThroughKey?: Secret;
  /** Epoch ms; the token's expiry is checked against it again (defence in depth, the query checks it too). */
  readonly now: number;
  /** The deployment's write switches: `MB_WRITES` and `MB_WRITES_EXPERIMENTAL` are both on. Default off. */
  readonly deploymentWrites?: boolean;
}

/**
 * A pass-through key keeps `Secret`'s protections but shows no hint: `whoami` would otherwise echo the last four
 * characters of a key the server does not store (P2-14: never echoed).
 */
class PassThroughSecret extends Secret {
  override hint(): string {
    return '…';
  }
}

/** Wraps a caller's own key for one request. */
export function passThroughSecret(key: string): Secret {
  return new PassThroughSecret(key);
}

const MAX_NAME = 32;

/**
 * The connection name of a workspace slug. Slugs may start with a digit and be 40 characters long; connection names
 * must start with a letter and hold 32 at most. A slug that already fits is used as is; any other becomes `w-<slug>`
 * cut to 32 characters. The name is only a label inside one request (one connection per request), so a cut cannot
 * collide with anything.
 */
export function connectionNameFor(slug: string): string {
  if (isConnectionName(slug)) return slug;
  return `w-${slug}`.slice(0, MAX_NAME);
}

/**
 * workspace.groups ∩ grant.groups ∩ catalogue groups; a stored list never grants `writes`: that group is served only
 * when `writes` (every write switch) is on. `accounting` only when its switch is on.
 */
export function effectiveGroups(
  workspaceGroups: readonly string[],
  grantGroups: readonly string[],
  accounting: boolean,
  writes = false,
): ToolGroup[] {
  const w = new Set(workspaceGroups);
  const g = new Set(grantGroups);
  return TOOL_GROUPS.filter((t) =>
    t === 'writes' ? writes : w.has(t) && g.has(t) && (t !== 'accounting' || accounting),
  );
}

/** The six switches of ADR-0024, all of which must be on. */
export function writesEnabled(row: AccessRow, deploymentWrites: boolean): boolean {
  return (
    deploymentWrites &&
    row.workspace.writes &&
    row.workspace.writesExperimental &&
    row.grant.writes &&
    row.token.writes
  );
}

export async function resolveAccess(
  row: AccessRow,
  keyring: Keyring,
  options: ResolveOptions,
): Promise<ResolvedAccess> {
  const { token, user, workspace, grant, instance, credential } = row;
  if (!isLive(token, options.now)) throw new ResolveError('token-not-live', 'The token is not live.');
  if (user.disabledAt !== undefined) throw new ResolveError('user-disabled', 'The user is disabled.');
  if (token.workspaceId !== workspace.id || grant.workspaceId !== workspace.id || grant.userId !== user.id)
    throw new ResolveError('wrong-workspace', 'The token, grant and workspace do not belong together.');
  if (grant.shopIds !== undefined && workspace.role !== 'operator')
    throw new ResolveError(
      'seller-allowlist',
      'A shop allowlist is only valid on an operator workspace; this grant has one on a seller workspace.',
    );

  // A personal workspace (ADR-0022) uses the grant holder's own credential and nothing else. The access query already
  // joins it only when it is this person's, for this instance and role; the checks below repeat that here (defence in
  // depth), so a row from any other source is refused as well.
  const personal = workspace.mode === 'personal';
  const passThrough = workspace.mode === 'pass-through';
  let auth: ConnectionAuth;
  let credentialId: string;
  let shopId: number | undefined;
  if (passThrough) {
    if (options.passThroughKey === undefined)
      throw new ResolveError('missing-pass-through-key', 'A pass-through workspace needs the caller’s key.');
    // The role decides how Mirakl reads the key: a seller shop key is the whole Authorization value, an operator
    // token is a bearer token (docs/RESEARCH.md §2).
    auth = { kind: workspace.role === 'seller' ? 'api-key' : 'bearer', secret: options.passThroughKey };
    // Nothing derived from the key, so a caller cannot mint limiter keys by varying it (audit #4): the limits and caches
    // keyed by credential id are per person and workspace. Safe because every one of them holds data only that person
    // may see anyway: the shop-name and reference-data caches hold what this person's own key returned, and are
    // never reached by another person (their id differs); the OAuth token cache is not used (pass-through keys are
    // bearer or shop keys); the shared limits (in flight, per operation, back-off) are the person's own budget.
    // A person who swaps keys inside one workspace shares their own entries, which only they can read.
    credentialId = `pt:${workspace.id}:${user.id}`;
  } else {
    if (credential === undefined)
      throw personal
        ? new ResolveError('missing-personal-key', 'The person has no key of their own for this workspace.')
        : new ResolveError('missing-credential', 'A stored workspace needs its credential.');
    if (personal) {
      if (credential.userId !== user.id || grant.credentialId !== credential.id)
        throw new ResolveError('missing-personal-key', 'The credential is not this person’s own key.');
      if (credential.instanceId !== workspace.instanceId)
        throw new ResolveError('invalid-connection', 'The personal key is for another instance.');
    } else if (credential.userId !== undefined) {
      throw new ResolveError('missing-credential', 'A stored workspace cannot use a person’s own key.');
    }
    if (credential.role !== workspace.role)
      throw new ResolveError('role-mismatch', 'The workspace role differs from its credential’s role.');
    const secret = await unseal(keyring, credential.sealed, credentialAad(credential));
    if (credential.authKind === 'oauth2') {
      if (credential.clientId === undefined)
        throw new ResolveError('invalid-connection', 'An OAuth credential needs a client id.');
      auth = {
        kind: 'oauth2',
        clientId: credential.clientId,
        clientSecret: secret,
        tokenUrl: instance.tokenUrl ?? DEFAULT_TOKEN_URL,
      };
    } else {
      auth = { kind: credential.authKind, secret };
    }
    credentialId = credential.id;
    shopId = credential.shopId;
  }

  const customerData = workspace.customerData && grant.customerData;
  const accounting = workspace.accounting && grant.accounting;
  const writes = writesEnabled(row, options.deploymentWrites === true);
  let connection: Connection;
  try {
    const made = makeConnection({
      name: connectionNameFor(workspace.slug),
      apiBase: instance.apiBase,
      role: workspace.role,
      auth,
      ...(shopId === undefined ? {} : { shopId }),
      ...(workspace.locale === undefined ? {} : { locale: workspace.locale }),
      customerData,
      accounting,
      ...(writes ? { writes: true } : {}),
      ...(grant.shopIds === undefined ? {} : { shopAllowlist: grant.shopIds }),
    });
    connection = { ...made, credentialId, ...(passThrough ? { passThrough: true } : {}) };
  } catch {
    // makeConnection's message lists field problems only, but a stored value could still be odd: say nothing of it.
    throw new ResolveError('invalid-connection', 'The workspace does not describe a valid connection.');
  }
  return {
    connection,
    groups: effectiveGroups(workspace.groups, grant.groups, accounting, writes),
    shopScoped: grant.shopIds !== undefined,
    userId: user.id,
    tokenId: token.id,
    workspaceId: workspace.id,
    passThrough,
    writes,
    approvalPolicy: workspace.approvalPolicy,
  };
}
