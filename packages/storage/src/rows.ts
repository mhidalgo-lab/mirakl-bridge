// SPDX-License-Identifier: Apache-2.0
// Column lists and row mappers. A row maps to a record; null columns become absent fields.

import { type GrantQuotaSettings, parseQuotas, type QuotaSettings } from './quotas.ts';
import type {
  AccessRow,
  AuditRecord,
  CredentialRecord,
  CredentialValidation,
  GrantRecord,
  IdentityRecord,
  InstanceRecord,
  OAuthClientRecord,
  OAuthCodeRecord,
  OAuthTokenRecord,
  PendingWriteRecord,
  SealedSecret,
  SessionRecord,
  SqlRow,
  SqlValue,
  TokenRecord,
  UserRecord,
  WorkspaceRecord,
} from './types.ts';

export const USER_COLS = ['id', 'name', 'email', 'role', 'created_at', 'disabled_at'] as const;
export const INSTANCE_COLS = ['id', 'name', 'api_base', 'token_url', 'created_at'] as const;
export const CREDENTIAL_COLS = [
  'id',
  'instance_id',
  'name',
  'role',
  'auth_kind',
  'client_id',
  'sealed',
  'hint',
  'shop_id',
  'validation',
  'created_at',
  'user_id',
] as const;
export const WORKSPACE_COLS = [
  'id',
  'slug',
  'name',
  'mode',
  'instance_id',
  'credential_id',
  'role',
  '"groups"',
  'customer_data',
  'accounting',
  'locale',
  'created_at',
  'writes',
  'writes_experimental',
  'approval_policy',
  'quotas',
] as const;
export const GRANT_COLS = [
  'id',
  'workspace_id',
  'user_id',
  '"groups"',
  'customer_data',
  'accounting',
  'shop_ids',
  'created_at',
  'credential_id',
  'writes',
  'quotas',
] as const;
export const IDENTITY_COLS = [
  'id',
  'user_id',
  'provider',
  'subject',
  'email',
  'created_at',
  'last_sign_in_at',
] as const;
export const SESSION_COLS = [
  'id',
  'user_id',
  'identity_id',
  'provider',
  'secret_hash',
  'created_at',
  'authenticated_at',
  'last_seen_at',
  'expires_at',
] as const;
export const TOKEN_COLS = [
  'id',
  'kind',
  'user_id',
  'workspace_id',
  'name',
  'hash',
  'created_at',
  'expires_at',
  'revoked_at',
  'last_used_at',
  'oauth_client_id',
  'writes',
] as const;
export const OAUTH_CLIENT_COLS = [
  'id',
  'client_id',
  'kind',
  'name',
  'redirect_uris',
  'auth_method',
  'secret_hash',
  'fetched_at',
  'stale_at',
  'created_at',
  'last_used_at',
  'disabled_at',
] as const;
export const OAUTH_CODE_COLS = [
  'hash',
  'device_id',
  'client_row_id',
  'redirect_uri',
  'resource',
  'code_challenge',
  'expires_at',
  'used_at',
] as const;
export const OAUTH_TOKEN_COLS = [
  'hash',
  'kind',
  'device_id',
  'client_row_id',
  'created_at',
  'expires_at',
  'rotated_at',
  'grace_sealed',
  'grace_until',
] as const;
export const AUDIT_COLS = [
  'seq',
  'at',
  'kind',
  'action',
  'outcome',
  'user_id',
  'token_id',
  'workspace_id',
  'target_id',
  'arg_names',
  'error_code',
  'upstream_requests',
  'duration_ms',
  'request_id',
  'pass_through',
] as const;

/** `SELECT` list for `cols` of `alias`, each renamed `<prefix><col>` (quotes stripped from the name). */
export function selectCols(cols: readonly string[], alias = '', prefix = ''): string {
  return cols
    .map((c) => {
      const name = c.replaceAll('"', '');
      return `${alias ? `${alias}.` : ''}${c} AS ${prefix}${name}`;
    })
    .join(', ');
}

type R = SqlRow;

function str(r: R, k: string): string {
  const v = r[k];
  if (typeof v !== 'string') throw new Error(`storage row: ${k} is not text`);
  return v;
}
function int(r: R, k: string): number {
  const v = r[k];
  if (typeof v !== 'number') throw new Error(`storage row: ${k} is not a number`);
  return v;
}
function optStr(r: R, k: string): string | undefined {
  const v = r[k];
  return v === null || v === undefined ? undefined : String(v);
}
function optInt(r: R, k: string): number | undefined {
  const v = r[k];
  return v === null || v === undefined ? undefined : Number(v);
}
const bool = (r: R, k: string): boolean => int(r, k) === 1;

/** Drops keys whose value is undefined (exactOptionalPropertyTypes). */
function compact<T extends object>(o: { [K in keyof T]: T[K] | undefined }): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out as T;
}

/** The sub-row of columns starting with `prefix`, prefix removed. */
export function subRow(row: R, prefix: string): R {
  const out: Record<string, SqlValue> = {};
  for (const [k, v] of Object.entries(row)) if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
  return out;
}

export function mapUser(r: R): UserRecord {
  return compact<UserRecord>({
    id: str(r, 'id'),
    name: str(r, 'name'),
    email: str(r, 'email'),
    role: str(r, 'role') as UserRecord['role'],
    createdAt: int(r, 'created_at'),
    disabledAt: optInt(r, 'disabled_at'),
  });
}

export function mapInstance(r: R): InstanceRecord {
  return compact<InstanceRecord>({
    id: str(r, 'id'),
    name: str(r, 'name'),
    apiBase: str(r, 'api_base'),
    tokenUrl: optStr(r, 'token_url'),
    createdAt: int(r, 'created_at'),
  });
}

export function mapCredential(r: R): CredentialRecord {
  const validation = optStr(r, 'validation');
  return compact<CredentialRecord>({
    id: str(r, 'id'),
    instanceId: str(r, 'instance_id'),
    name: str(r, 'name'),
    role: str(r, 'role') as CredentialRecord['role'],
    authKind: str(r, 'auth_kind') as CredentialRecord['authKind'],
    clientId: optStr(r, 'client_id'),
    sealed: JSON.parse(str(r, 'sealed')) as SealedSecret,
    hint: str(r, 'hint'),
    shopId: optInt(r, 'shop_id'),
    validation: validation === undefined ? undefined : (JSON.parse(validation) as CredentialValidation),
    userId: optStr(r, 'user_id'),
    createdAt: int(r, 'created_at'),
  });
}

export function mapWorkspace(r: R): WorkspaceRecord {
  const quotas = optStr(r, 'quotas');
  return compact<WorkspaceRecord>({
    id: str(r, 'id'),
    slug: str(r, 'slug'),
    name: str(r, 'name'),
    mode: str(r, 'mode') as WorkspaceRecord['mode'],
    instanceId: str(r, 'instance_id'),
    credentialId: optStr(r, 'credential_id'),
    role: str(r, 'role') as WorkspaceRecord['role'],
    groups: JSON.parse(str(r, 'groups')) as string[],
    customerData: bool(r, 'customer_data'),
    accounting: bool(r, 'accounting'),
    writes: bool(r, 'writes'),
    writesExperimental: bool(r, 'writes_experimental'),
    approvalPolicy: str(r, 'approval_policy') as WorkspaceRecord['approvalPolicy'],
    locale: optStr(r, 'locale'),
    quotas: quotas === undefined ? undefined : parseQuotas<QuotaSettings>(quotas, false),
    createdAt: int(r, 'created_at'),
  });
}

export function mapGrant(r: R): GrantRecord {
  const shops = optStr(r, 'shop_ids');
  const quotas = optStr(r, 'quotas');
  return compact<GrantRecord>({
    id: str(r, 'id'),
    workspaceId: str(r, 'workspace_id'),
    userId: str(r, 'user_id'),
    groups: JSON.parse(str(r, 'groups')) as string[],
    customerData: bool(r, 'customer_data'),
    accounting: bool(r, 'accounting'),
    shopIds: shops === undefined ? undefined : (JSON.parse(shops) as number[]),
    credentialId: optStr(r, 'credential_id'),
    writes: bool(r, 'writes'),
    quotas: quotas === undefined ? undefined : parseQuotas<GrantQuotaSettings>(quotas, true),
    createdAt: int(r, 'created_at'),
  });
}

export function mapIdentity(r: R): IdentityRecord {
  return compact<IdentityRecord>({
    id: str(r, 'id'),
    userId: str(r, 'user_id'),
    provider: str(r, 'provider') as IdentityRecord['provider'],
    subject: str(r, 'subject'),
    email: str(r, 'email'),
    createdAt: int(r, 'created_at'),
    lastSignInAt: optInt(r, 'last_sign_in_at'),
  });
}

export function mapSession(r: R): SessionRecord {
  return {
    id: str(r, 'id'),
    userId: str(r, 'user_id'),
    identityId: str(r, 'identity_id'),
    provider: str(r, 'provider') as SessionRecord['provider'],
    secretHash: str(r, 'secret_hash'),
    createdAt: int(r, 'created_at'),
    authenticatedAt: int(r, 'authenticated_at'),
    lastSeenAt: int(r, 'last_seen_at'),
    expiresAt: int(r, 'expires_at'),
  };
}

export function mapToken(r: R): TokenRecord {
  return compact<TokenRecord>({
    id: str(r, 'id'),
    kind: str(r, 'kind') as TokenRecord['kind'],
    userId: str(r, 'user_id'),
    workspaceId: optStr(r, 'workspace_id'),
    name: str(r, 'name'),
    hash: str(r, 'hash'),
    createdAt: int(r, 'created_at'),
    expiresAt: optInt(r, 'expires_at'),
    revokedAt: optInt(r, 'revoked_at'),
    lastUsedAt: optInt(r, 'last_used_at'),
    oauthClientId: optStr(r, 'oauth_client_id'),
    writes: bool(r, 'writes'),
  });
}

export function mapOAuthClient(r: R): OAuthClientRecord {
  return compact<OAuthClientRecord>({
    id: str(r, 'id'),
    clientId: str(r, 'client_id'),
    kind: str(r, 'kind') as OAuthClientRecord['kind'],
    name: optStr(r, 'name'),
    redirectUris: JSON.parse(str(r, 'redirect_uris')) as string[],
    authMethod: str(r, 'auth_method') as OAuthClientRecord['authMethod'],
    secretHash: optStr(r, 'secret_hash'),
    fetchedAt: optInt(r, 'fetched_at'),
    staleAt: optInt(r, 'stale_at'),
    createdAt: int(r, 'created_at'),
    lastUsedAt: optInt(r, 'last_used_at'),
    disabledAt: optInt(r, 'disabled_at'),
  });
}

export function mapOAuthCode(r: R): OAuthCodeRecord {
  return compact<OAuthCodeRecord>({
    hash: str(r, 'hash'),
    deviceId: str(r, 'device_id'),
    clientRowId: str(r, 'client_row_id'),
    redirectUri: str(r, 'redirect_uri'),
    resource: str(r, 'resource'),
    codeChallenge: str(r, 'code_challenge'),
    expiresAt: int(r, 'expires_at'),
    usedAt: optInt(r, 'used_at'),
  });
}

export function mapOAuthToken(r: R): OAuthTokenRecord {
  return compact<OAuthTokenRecord>({
    hash: str(r, 'hash'),
    kind: str(r, 'kind') as OAuthTokenRecord['kind'],
    deviceId: str(r, 'device_id'),
    clientRowId: str(r, 'client_row_id'),
    createdAt: int(r, 'created_at'),
    expiresAt: int(r, 'expires_at'),
    rotatedAt: optInt(r, 'rotated_at'),
    graceSealed: optStr(r, 'grace_sealed'),
    graceUntil: optInt(r, 'grace_until'),
  });
}

export function mapAudit(r: R): AuditRecord {
  const names = optStr(r, 'arg_names');
  const pt = optInt(r, 'pass_through');
  return compact<AuditRecord>({
    seq: int(r, 'seq'),
    at: int(r, 'at'),
    kind: str(r, 'kind') as AuditRecord['kind'],
    action: str(r, 'action'),
    outcome: str(r, 'outcome') as AuditRecord['outcome'],
    userId: optStr(r, 'user_id'),
    tokenId: optStr(r, 'token_id'),
    workspaceId: optStr(r, 'workspace_id'),
    targetId: optStr(r, 'target_id'),
    argNames: names === undefined ? undefined : (JSON.parse(names) as string[]),
    errorCode: optStr(r, 'error_code'),
    upstreamRequests: optInt(r, 'upstream_requests'),
    durationMs: optInt(r, 'duration_ms'),
    requestId: optStr(r, 'request_id'),
    passThrough: pt === undefined ? undefined : pt === 1,
  });
}

export const PENDING_WRITE_COLS = [
  'id',
  'user_id',
  'token_id',
  'workspace_id',
  'grant_id',
  'tool',
  'connection',
  'operation',
  'fingerprint',
  'summary',
  'changes_json',
  'confirmations_json',
  'notes_json',
  'targets_json',
  'request_json',
  'status',
  'created_at',
  'expires_at',
  'approved_via',
  'approved_at',
  'outcome',
  'error_code',
  'ended_at',
] as const;

export function mapPendingWrite(r: R): PendingWriteRecord {
  return compact<PendingWriteRecord>({
    id: str(r, 'id'),
    userId: str(r, 'user_id'),
    tokenId: str(r, 'token_id'),
    workspaceId: str(r, 'workspace_id'),
    grantId: str(r, 'grant_id'),
    tool: str(r, 'tool'),
    connection: str(r, 'connection'),
    operation: str(r, 'operation'),
    fingerprint: str(r, 'fingerprint'),
    summary: str(r, 'summary'),
    changes: JSON.parse(str(r, 'changes_json')) as unknown[],
    confirmations: JSON.parse(str(r, 'confirmations_json')) as unknown[],
    notes: JSON.parse(str(r, 'notes_json')) as string[],
    targets: JSON.parse(str(r, 'targets_json')) as string[],
    request: JSON.parse(str(r, 'request_json')) as unknown,
    status: str(r, 'status') as PendingWriteRecord['status'],
    createdAt: int(r, 'created_at'),
    expiresAt: int(r, 'expires_at'),
    approvedVia: optStr(r, 'approved_via') as PendingWriteRecord['approvedVia'],
    approvedAt: optInt(r, 'approved_at'),
    outcome: optStr(r, 'outcome') as PendingWriteRecord['outcome'],
    errorCode: optStr(r, 'error_code'),
    endedAt: optInt(r, 'ended_at'),
  });
}

export const ACCESS_SELECT: string = [
  selectCols(TOKEN_COLS, 't', 't_'),
  selectCols(USER_COLS, 'u', 'u_'),
  selectCols(WORKSPACE_COLS, 'w', 'w_'),
  selectCols(GRANT_COLS, 'g', 'g_'),
  selectCols(INSTANCE_COLS, 'i', 'i_'),
  selectCols(CREDENTIAL_COLS, 'c', 'c_'),
].join(', ');

export function mapAccess(r: R): AccessRow {
  const credential =
    r['c_id'] === null || r['c_id'] === undefined ? undefined : mapCredential(subRow(r, 'c_'));
  return {
    token: mapToken(subRow(r, 't_')),
    user: mapUser(subRow(r, 'u_')),
    workspace: mapWorkspace(subRow(r, 'w_')),
    grant: mapGrant(subRow(r, 'g_')),
    instance: mapInstance(subRow(r, 'i_')),
    ...(credential ? { credential } : {}),
  };
}
