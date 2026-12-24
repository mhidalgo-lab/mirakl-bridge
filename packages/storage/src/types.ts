// SPDX-License-Identifier: Apache-2.0
// The team server's storage contract (P2-01, ADR-0018). Runtime-free: no `node:*`, no driver. Every adapter (node:sqlite
// in Phase 2, D1 in Phase 3) implements the small `SqlDriver` below; the queries, the schema and the migrations are
// written once in this package (SQLite dialect, which D1 speaks too). Records hold our own configuration and counters,
// never Mirakl response data, except a sealed, short-lived task result (ADR-0030). Secrets are stored sealed (P2-03) and only `@mirakl-bridge/auth` opens them.

import type { GrantQuotaSettings, QuotaPatch, QuotaSettings, QuotaStore } from './quotas.ts';
import type { TaskStoreRecords } from './tasks.ts';

// ---------------------------------------------------------------------------------------------------------------
// Driver

/** A value a statement binds. Booleans are stored as 0/1, lists and objects as JSON text, times as epoch ms. */
export type SqlValue = string | number | null;

export interface SqlStatement {
  readonly sql: string;
  readonly params?: readonly SqlValue[];
  /** Set on a statement that inserts one audit row: what it inserts, for `SqlStorageOptions.onAudit`. */
  readonly auditRow?: NewAuditRecord;
}

export type SqlRow = Readonly<Record<string, SqlValue>>;

/**
 * What an adapter provides. Async because D1 is. `batch` runs its statements in one transaction: all or nothing, in
 * order. There are no interactive transactions (D1 has none): a write that must be atomic is one batch.
 */
export interface SqlDriver {
  /** Rows of one read statement. */
  all(statement: SqlStatement): Promise<SqlRow[]>;
  /** Runs one write statement; `changes` is the number of rows it changed. */
  run(statement: SqlStatement): Promise<{ readonly changes: number }>;
  /** Runs statements atomically, in order; returns each statement's changed-row count. */
  batch(statements: readonly SqlStatement[]): Promise<ReadonlyArray<{ readonly changes: number }>>;
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------------------------
// Paging

/** Keyset paging (P2-01): `after` is the opaque cursor of the previous page's last row; never an offset. */
export interface PageRequest {
  /** Rows per page, 1-100; default 50. */
  readonly limit?: number;
  readonly after?: string;
}

export interface Page<T> {
  readonly items: readonly T[];
  /** Absent on the last page. */
  readonly next?: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Records. Ids are random strings made by the storage (`<prefix>_<26 base32 chars>`, e.g. `usr_…`, `wsp_…`).
// Times are epoch milliseconds.

/** Owner: everything, including instances, credentials and admins. Admin: everything else. Member: uses workspaces. */
export type UserRole = 'owner' | 'admin' | 'member';
export type Role = 'operator' | 'seller';
export type AuthKind = 'api-key' | 'bearer' | 'oauth2';

export interface UserRecord {
  readonly id: string;
  /** Display name typed by an admin: our data, shown to admins only. */
  readonly name: string;
  /** Lower-cased; unique. Used later by sign-in (Phase 4). */
  readonly email: string;
  readonly role: UserRole;
  readonly createdAt: number;
  readonly disabledAt?: number;
}

/** A Mirakl instance the server may call (P2-15 policy checked on create and on boot). */
export interface InstanceRecord {
  readonly id: string;
  /** Short label, `^[a-z][a-z0-9_-]{0,31}$`; unique. */
  readonly name: string;
  /** Normalised API base ending in `/api` (core `normaliseApiBase`). */
  readonly apiBase: string;
  /** OAuth token endpoint of this instance's environment (core `KNOWN_TOKEN_URLS`); default production. */
  readonly tokenUrl?: string;
  readonly createdAt: number;
}

/** A secret sealed with envelope encryption (P2-03). Opaque to storage; stored as JSON text. */
export interface SealedSecret {
  /** Format version of this record. */
  readonly v: 1;
  /** Master key version that wrapped `dk`. */
  readonly kv: number;
  /** Data key wrapped by the master key: base64url of iv (12 bytes) followed by the AES-GCM ciphertext. */
  readonly dk: string;
  /** base64url of the 12-byte iv for `ct`. */
  readonly iv: string;
  /** base64url of the AES-GCM ciphertext of the secret under the data key. */
  readonly ct: string;
}

/** What the last probe of a credential found (P2-13). Our words and numbers, no upstream text. */
export interface CredentialValidation {
  readonly checkedAt: number;
  /** ok: authenticated and the role matched; mismatch: authenticated as the other role; failed: did not authenticate;
   * unknown: could not tell (network, 5xx, API disabled). */
  readonly status: 'ok' | 'mismatch' | 'failed' | 'unknown';
  readonly detectedRole?: Role;
  /** For a shop key: the shop it belongs to. */
  readonly shopId?: number;
  /** An `MB_*` error code when the probe failed. */
  readonly errorCode?: string;
}

export interface CredentialRecord {
  readonly id: string;
  readonly instanceId: string;
  /** Label, same pattern as instance names; unique per instance. */
  readonly name: string;
  readonly role: Role;
  readonly authKind: AuthKind;
  /** OAuth client id (not a secret). */
  readonly clientId?: string;
  /** The API key, bearer token or OAuth client secret, sealed. Associated data: the credential id. */
  readonly sealed: SealedSecret;
  /** The last four characters of the secret, for display (`Secret.hint()`), computed before sealing. */
  readonly hint: string;
  /** Seller users with several shops: the shop every call acts for. */
  readonly shopId?: number;
  readonly validation?: CredentialValidation;
  /** A personal key (ADR-0022): the person who owns it. Absent for the shared credentials of stored workspaces. */
  readonly userId?: string;
  readonly createdAt: number;
}

/**
 * A workspace is one connection offered at `/w/<slug>/mcp`: an instance and a credential (or, in pass-through mode, an
 * instance and the caller's own key on every request, P2-14), with the tool groups and data switches it allows.
 */
export interface WorkspaceRecord {
  readonly id: string;
  /** URL segment, `^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$`; unique. */
  readonly slug: string;
  readonly name: string;
  /** `personal` (ADR-0022): an instance and a role, with each person's own key in their grant (P4-07). */
  readonly mode: 'stored' | 'pass-through' | 'personal';
  readonly instanceId: string;
  /** Set in stored mode, absent in pass-through and personal mode. */
  readonly credentialId?: string;
  /** Pass-through mode: the role callers' keys must have. Stored mode: the credential's role. */
  readonly role: Role;
  /** Tool groups the workspace allows (core TOOL_GROUPS, never `writes`). */
  readonly groups: readonly string[];
  /** Customer personal data allowed (ADR-0013); shown only when the grant allows it too. */
  readonly customerData: boolean;
  /** Accounting documents allowed (ADR-0017); shown only when the grant allows it too. */
  readonly accounting: boolean;
  /** Opt-in writes (ADR-0024), switch 1 of 2 of the workspace: needs `writesExperimental` too while writes are experimental. */
  readonly writes: boolean;
  /** The owner's acknowledgement that writes are unverified on a real instance (ADR-0024). */
  readonly writesExperimental: boolean;
  /** Where a person approves a write: only on the panel page, or in the client when it can ask (ADR-0024). */
  readonly approvalPolicy: 'panel' | 'client';
  readonly locale?: string;
  /** The quota each grant gets unless it overrides it (ADR-0028). Absent: none. */
  readonly quotas?: QuotaSettings;
  readonly createdAt: number;
}

/** Who may use a workspace, and how much of it. One grant per user and workspace. */
export interface GrantRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  /** Tool groups granted; the effective set is this ∩ the workspace's groups. */
  readonly groups: readonly string[];
  readonly customerData: boolean;
  readonly accounting: boolean;
  /** Opt-in writes (ADR-0024): this person may write on the workspace when every other switch is on. */
  readonly writes: boolean;
  /** Operator workspaces only: the shops this person may see; absent means every shop. Never empty. */
  readonly shopIds?: readonly number[];
  /** Personal workspaces: the grant holder's own credential (ADR-0022). */
  readonly credentialId?: string;
  /** This person's quota overrides (ADR-0028). Absent: the workspace's. */
  readonly quotas?: GrantQuotaSettings;
  readonly createdAt: number;
}

/** Who a person signed in with (ADR-0022). */
export type IdentityProviderId = 'google' | 'github' | 'oidc' | 'cf-access';

/** A person's one bound identity: `(provider, subject)` is unique, and so is `userId`. */
export interface IdentityRecord {
  readonly id: string;
  readonly userId: string;
  readonly provider: IdentityProviderId;
  /** The provider's stable subject (`sub`, GitHub's numeric id). Never an email. */
  readonly subject: string;
  /** The verified email at the last bind: display only, never a key. */
  readonly email: string;
  readonly createdAt: number;
  readonly lastSignInAt?: number;
}

/** Input of `workspaces.create`: the switches of ADR-0024 are optional and default to off (policy `panel`). */
export type NewWorkspace = Omit<
  WorkspaceRecord,
  'id' | 'createdAt' | 'writes' | 'writesExperimental' | 'approvalPolicy'
> &
  Partial<Pick<WorkspaceRecord, 'writes' | 'writesExperimental' | 'approvalPolicy'>>;
/** Input of `grants.create`: `writes` defaults to off. */
export type NewGrant = Omit<GrantRecord, 'id' | 'createdAt' | 'writes'> &
  Partial<Pick<GrantRecord, 'writes'>>;
/** Input of `tokens.create`: `writes` defaults to off. */
export type NewToken = Omit<TokenRecord, 'id' | 'createdAt' | 'revokedAt' | 'lastUsedAt' | 'writes'> &
  Partial<Pick<TokenRecord, 'writes'>>;

/**
 * Everything one configuration import writes (ADR-0031). The caller chooses the ids of new records, so they can refer
 * to each other; `audit` holds the audit rows of the changes.
 */
export interface ConfigChanges {
  readonly instances: ReadonlyArray<Omit<InstanceRecord, 'createdAt'>>;
  /** Shared credentials only. */
  readonly credentials: ReadonlyArray<Omit<CredentialRecord, 'createdAt' | 'validation' | 'userId'>>;
  readonly workspaces: ReadonlyArray<NewWorkspace & { readonly id: string }>;
  readonly grants: ReadonlyArray<NewGrant & { readonly id: string }>;
  /** New secrets of existing shared credentials; their recorded validation is cleared. */
  readonly secrets: ReadonlyArray<{
    readonly id: string;
    readonly sealed: SealedSecret;
    readonly hint: string;
  }>;
  readonly workspaceUpdates: ReadonlyArray<{
    readonly id: string;
    readonly patch: Parameters<Storage['workspaces']['update']>[1];
  }>;
  readonly grantUpdates: ReadonlyArray<{
    readonly id: string;
    readonly patch: Parameters<Storage['grants']['update']>[1];
  }>;
  readonly audit: readonly NewAuditRecord[];
  /**
   * Every existing record the changes were planned against, as it was read. The batch fails as a whole (`conflict`)
   * when one of them is gone or differs; every record the changes update must be listed.
   */
  readonly expect: {
    readonly instances: readonly InstanceRecord[];
    readonly credentials: readonly CredentialRecord[];
    readonly workspaces: readonly WorkspaceRecord[];
    readonly grants: readonly GrantRecord[];
    /** The people new grants are for: still under this email. */
    readonly users: ReadonlyArray<{ readonly id: string; readonly email: string }>;
  };
}

/** A browser session of the panel. Only the SHA-256 of the cookie's secret is stored. */
export interface SessionRecord {
  /** `ses_…`: the first half of the cookie value. Not secret. */
  readonly id: string;
  readonly userId: string;
  readonly identityId: string;
  readonly provider: IdentityProviderId;
  /** Lower-case hex SHA-256 of the cookie's secret half. */
  readonly secretHash: string;
  readonly createdAt: number;
  /** When the person last proved who they are to the provider (the sign-in); re-authentication renews it. */
  readonly authenticatedAt: number;
  /** Written at most once a minute. */
  readonly lastSeenAt: number;
  /** Absolute expiry. */
  readonly expiresAt: number;
}

/** `device`: one person on one device for one workspace (`mbd_…`). `admin`: the admin API (`mba_…`). */
export type TokenKind = 'device' | 'admin';

export interface TokenRecord {
  readonly id: string;
  readonly kind: TokenKind;
  readonly userId: string;
  /** Device tokens: the one workspace they open. Absent for admin tokens. */
  readonly workspaceId?: string;
  /** Label typed when the token was made ("laptop", "ci"). */
  readonly name: string;
  /** Lower-case hex SHA-256 of the whole token string. The token itself is never stored. */
  readonly hash: string;
  readonly createdAt: number;
  readonly expiresAt?: number;
  readonly revokedAt?: number;
  readonly lastUsedAt?: number;
  /**
   * OAuth devices only (ADR-0023): the `oauth_clients` row id of the client whose consent made this device. Such a row
   * is a `device` token whose `hash` nobody holds; its OAuth access and refresh tokens live in `oauth_tokens`.
   */
  readonly oauthClientId?: string;
  /** Opt-in writes (ADR-0024): a device token (also the device row an OAuth consent makes) writes only with this. */
  readonly writes: boolean;
}

/** One audit row (P2-08). Names and numbers only: no argument values, no upstream text, no secret. */
export interface AuditRecord {
  /** Monotonic within one database; the keyset for paging. */
  readonly seq: number;
  readonly at: number;
  readonly kind: 'tool' | 'admin' | 'auth' | 'write';
  /** Tool name (`search_orders`) or admin action (`grant.create`) or auth event (`token.refused`). */
  readonly action: string;
  readonly outcome: 'ok' | 'error' | 'refused' | 'unknown';
  readonly userId?: string;
  readonly tokenId?: string;
  readonly workspaceId?: string;
  /** Admin actions: the record the action touched (`wsp_…`). */
  readonly targetId?: string;
  /** Tool calls: argument names given, sorted. */
  readonly argNames?: readonly string[];
  readonly errorCode?: string;
  readonly upstreamRequests?: number;
  readonly durationMs?: number;
  readonly requestId?: string;
  /** Pass-through route (P2-14). */
  readonly passThrough?: boolean;
}

export type NewAuditRecord = Omit<AuditRecord, 'seq'>;

/** A bounded audit search (P4-05). `from` and `to` are required: every search is a time range (`from <= at < to`). */
export interface AuditSearch {
  readonly from: number;
  readonly to: number;
  readonly kind?: AuditRecord['kind'];
  readonly action?: string;
  readonly outcome?: AuditRecord['outcome'];
  readonly userId?: string;
  readonly workspaceId?: string;
  readonly errorCode?: string;
  /** Rows per page, 1-500; default 50. */
  readonly limit?: number;
  /** Opaque cursor of the previous page: continues below its last scanned row. */
  readonly after?: string;
  /** Most index entries one call examines, 100-20000; default 2000. */
  readonly scanCap?: number;
}

export interface AuditSearchPage {
  readonly items: readonly AuditRecord[];
  /** Present when there may be more to see (including after a short page). */
  readonly next?: string;
  /** True when the page stopped at the scan cap: it can hold fewer rows than asked for although `next` leads on. */
  readonly truncated: boolean;
}

/** One group of `audit.usage` (tool calls only). `key` is null for calls that carry no such id. */
export interface UsageGroup {
  readonly key: string | null;
  readonly calls: number;
  readonly upstreamRequests: number;
  readonly errors: number;
  readonly refused: number;
  /** Mean duration of the calls that recorded one, rounded; undefined when none did. */
  readonly avgDurationMs?: number;
}

export interface UsageReport {
  readonly totals: Omit<UsageGroup, 'key'>;
  /** The most active groups, at most `top` each, busiest first; the rest is `total - sum of these`. */
  readonly byWorkspace: readonly UsageGroup[];
  readonly byTool: readonly UsageGroup[];
  readonly byUser: readonly UsageGroup[];
  /** Tool rows examined. */
  readonly scanned: number;
  /** True when the period holds more tool rows than the scan cap: the figures cover the newest `scanned` rows. */
  readonly capped: boolean;
}

/** Display names for ids on a page: `users` and `workspaces` map an id to its name. Unknown ids are absent. */
export interface DirectoryNames {
  readonly users: ReadonlyMap<string, string>;
  readonly workspaces: ReadonlyMap<string, string>;
}

/** One grant of a person with its workspace and, on a personal workspace, the person's own key. */
export interface AccountWorkspace {
  readonly grant: GrantRecord;
  readonly workspace: WorkspaceRecord;
  readonly credential?: CredentialRecord;
}

// ---------------------------------------------------------------------------------------------------------------
// The effective-permission row (P2-04): everything one MCP request needs, read in one round trip.

export interface AccessRow {
  readonly token: TokenRecord;
  readonly user: UserRecord;
  readonly workspace: WorkspaceRecord;
  readonly grant: GrantRecord;
  readonly instance: InstanceRecord;
  /** Absent for pass-through workspaces, and for a personal workspace whose caller has no usable key of their own. */
  readonly credential?: CredentialRecord;
}

// ---------------------------------------------------------------------------------------------------------------
// Pending writes (ADR-0024, Phase 7): what a person decides on before a write is sent.

export type PendingWriteStatus = 'pending' | 'approved' | 'declined' | 'executing' | 'done';
export type PendingWriteOutcome = 'ok' | 'error' | 'unknown';

/**
 * One pending write. `changes`, `confirmations`, `notes`, `targets` and `request` are JSON the core's write pipeline
 * built (core `PreviewChange`, `WriteConfirmation`, strings): this package stores and returns them, nothing more.
 * `request` can hold message text; the row is purged 24 hours after it ends and is never exported.
 */
export interface PendingWriteRecord {
  /** 32 hex characters (128 random bits): the only thing a link or an agent holds. */
  readonly id: string;
  readonly userId: string;
  readonly tokenId: string;
  readonly workspaceId: string;
  readonly grantId: string;
  readonly tool: string;
  readonly connection: string;
  readonly operation: string;
  readonly fingerprint: string;
  readonly summary: string;
  readonly changes: readonly unknown[];
  readonly confirmations: readonly unknown[];
  readonly notes: readonly string[];
  readonly targets: readonly string[];
  readonly request: unknown;
  readonly status: PendingWriteStatus;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly approvedVia?: 'client' | 'panel';
  readonly approvedAt?: number;
  readonly outcome?: PendingWriteOutcome;
  readonly errorCode?: string;
  readonly endedAt?: number;
}

export interface NewPendingWrite {
  /** Chosen by the caller: 32 lower-case hex characters. */
  readonly id: string;
  readonly userId: string;
  readonly tokenId: string;
  readonly workspaceId: string;
  readonly grantId: string;
  readonly tool: string;
  readonly connection: string;
  readonly operation: string;
  readonly fingerprint: string;
  readonly summary: string;
  readonly changes: readonly unknown[];
  readonly confirmations: readonly unknown[];
  readonly notes: readonly string[];
  readonly targets: readonly string[];
  readonly request: unknown;
  readonly expiresAt: number;
}

/** Who asks. The agent side gives all three; the panel knows only the person. Anything else reads as unknown. */
export interface PendingWriteScope {
  readonly userId: string;
  readonly tokenId?: string;
  readonly workspaceId?: string;
}

/** The two daily allowances of approved writes. `undefined`: no such limit. */
export interface WriteLimits {
  readonly grantId: string;
  readonly grant?: number;
  readonly deployment?: number;
}

export interface WriteAllowanceLeft {
  readonly grant?: number;
  readonly deployment?: number;
}

/** What `decide` did. `limit`: an allowance is used up (nothing changed); `not_pending`: unknown, someone else's, decided or expired. */
export type PendingDecision = 'ok' | 'not_pending' | 'limit' | 'writes_off';
export type PendingClaim = 'claimed' | 'not_approved' | 'mismatch' | 'expired';

/**
 * The pending-write store. Every state change is ONE guarded batch (no interactive transactions), with its audit row
 * in the same batch and only when the change applies; a failing audit insert rolls the batch back.
 */
export interface PendingWriteStore {
  /**
   * Inserts the pending write while the person holds fewer than `maxPending` live ones (`conflict`, `pending-cap`) and
   * the grant is theirs and the token is neither revoked nor expired (`conflict`, `access-ended`).
   */
  create(
    input: NewPendingWrite,
    now: number,
    opts: { maxPending: number } & MutationOptions,
  ): Promise<PendingWriteRecord>;
  /** The write, only for the person (and token, workspace) it was proposed for. */
  get(id: string, scope: PendingWriteScope): Promise<PendingWriteRecord | undefined>;
  /** The person's writes still waiting for a decision (status pending, not expired), newest first, at most `limit`. */
  listPending(userId: string, now: number, limit?: number): Promise<readonly PendingWriteRecord[]>;
  /**
   * `approve`: pending → approved while it is the person's and not expired, charging BOTH daily windows in the same
   * batch (`wg:<grantId>` and `wd:`), and only when both have room. `decline`: pending → declined (no charge).
   */
  decide(
    id: string,
    scope: PendingWriteScope,
    decision: 'approve' | 'decline',
    via: 'client' | 'panel',
    now: number,
    limits: WriteLimits,
    opts?: MutationOptions,
  ): Promise<PendingDecision>;
  /**
   * approved → executing while the fingerprint matches and it has not expired, with `opts.audit` (the `write.intent`
   * row) in the same batch: no row, no claim.
   */
  claim(
    id: string,
    scope: PendingWriteScope,
    fingerprint: string,
    now: number,
    opts: { readonly audit: NewAuditRecord },
  ): Promise<PendingClaim>;
  /** executing → done with the outcome; the audit row (`write.outcome`) in the same batch. Returns whether it applied. */
  finish(
    id: string,
    scope: PendingWriteScope,
    outcome: PendingWriteOutcome,
    errorCode: string | null,
    now: number,
    opts?: MutationOptions,
  ): Promise<boolean>;
  /** Deletes writes that ended (or expired) more than 24 hours ago, at most `max` per call; returns how many. */
  purge(now: number, max: number): Promise<number>;
  /** What is left of the two daily allowances. */
  remaining(limits: WriteLimits, now: number): Promise<WriteAllowanceLeft>;
}

// ---------------------------------------------------------------------------------------------------------------
// Shared limits (P2-07). They live in storage so they hold across processes (L-202).

export interface WindowHit {
  readonly allowed: boolean;
  /** Hits counted in the current window, this one included when allowed. */
  readonly count: number;
  /** When the window resets: retry after this time when refused. */
  readonly resetAt: number;
}

export interface LeaseResult {
  readonly acquired: boolean;
  /** Lease id to release; present when acquired. */
  readonly leaseId?: string;
  /** Leases held for the key now. */
  readonly held: number;
}

export interface LimitStore {
  /** Fixed-window counter: counts one hit for `key` unless `limit` hits were already counted in the window. */
  hit(key: string, limit: number, windowMs: number, now: number): Promise<WindowHit>;
  /** Concurrency lease: at most `max` live leases per key; a lease expires after `ttlMs` (crashed holders). */
  acquire(key: string, max: number, ttlMs: number, now: number): Promise<LeaseResult>;
  release(key: string, leaseId: string): Promise<void>;
  /** Shared back-off (a 429 for one caller pauses every caller of the key): set only ever moves later. */
  setBackoff(key: string, until: number): Promise<void>;
  /** The time callers of `key` must wait for; undefined or a past time when none. */
  backoffUntil(key: string, now: number): Promise<number | undefined>;
  /** Deletes windows whose reset has passed, expired leases and past back-offs, at most `max` of each per call;
   * returns how many rows went. Nothing live is touched: an expired row decides nothing any more. */
  purge(now: number, max: number): Promise<number>;
}

// ---------------------------------------------------------------------------------------------------------------
// OAuth for MCP clients (ADR-0023, Phase 5)

export type OAuthClientKind = 'cimd' | 'dcr';
export type OAuthClientAuthMethod = 'none' | 'client_secret_basic' | 'client_secret_post';

/** A client of the authorization server: a fetched Client ID Metadata Document, or a dynamically registered client. */
export interface OAuthClientRecord {
  /** Our row id (`ocl_…`). Audit rows and devices point at this, never at `clientId`. */
  readonly id: string;
  /** The OAuth `client_id`: the document URL for CIMD, `dcr_…` for DCR. Unique. */
  readonly clientId: string;
  readonly kind: OAuthClientKind;
  /** Sanitised display name (at most 60 characters), or absent. */
  readonly name?: string;
  /** Validated redirect URIs, 1 to 10. */
  readonly redirectUris: readonly string[];
  readonly authMethod: OAuthClientAuthMethod;
  /** DCR confidential clients: lower-case hex SHA-256 of the client secret. */
  readonly secretHash?: string;
  /** CIMD: when the document was last fetched and validated. */
  readonly fetchedAt?: number;
  /** CIMD: when the stored fields must be fetched again (fetchedAt + bounded max-age). */
  readonly staleAt?: number;
  readonly createdAt: number;
  /** Last consent or token use, at most once a minute (best effort). */
  readonly lastUsedAt?: number;
  readonly disabledAt?: number;
}

/** A client row with what the admin screen shows next to it. */
export interface OAuthClientView extends OAuthClientRecord {
  /** Live OAuth devices of this client. */
  readonly liveDevices: number;
}

/** One authorization code (single use). Only the hash of the code is stored. */
export interface OAuthCodeRecord {
  readonly hash: string;
  /** The device (`tokens` row) the consent made. */
  readonly deviceId: string;
  /** `oauth_clients.id`. */
  readonly clientRowId: string;
  readonly redirectUri: string;
  readonly resource: string;
  /** S256 code challenge (base64url, 43 characters). */
  readonly codeChallenge: string;
  readonly expiresAt: number;
  readonly usedAt?: number;
}

export type OAuthTokenKind = 'access' | 'refresh';

/** An OAuth access or refresh token. Only the hash is stored. */
export interface OAuthTokenRecord {
  readonly hash: string;
  readonly kind: OAuthTokenKind;
  readonly deviceId: string;
  readonly clientRowId: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  /** Refresh tokens: when it was exchanged for a new pair. */
  readonly rotatedAt?: number;
  /** Refresh tokens, for 30 seconds after rotation: the successor pair, sealed (ADR-0023, P5-05). */
  readonly graceSealed?: string;
  readonly graceUntil?: number;
}

/** A new access and refresh token pair, hashes only, written together. */
export interface OAuthTokenPair {
  readonly accessHash: string;
  readonly accessExpiresAt: number;
  readonly refreshHash: string;
  readonly refreshExpiresAt: number;
}

/** Outcome of a refresh-token rotation (`oauth.rotate`). */
export type OAuthRotation =
  /** The old token was live and unrotated: it is rotated now and the new pair is stored. */
  | { readonly outcome: 'rotated'; readonly device: TokenRecord }
  /** Already rotated, within its grace window: the sealed successor pair, to answer the same again. */
  | { readonly outcome: 'grace'; readonly graceSealed: string; readonly device: TokenRecord }
  /** Already rotated, past the grace window: the device (whole family) has been revoked in this call. */
  | { readonly outcome: 'replay'; readonly deviceId: string }
  /** Unknown, expired, of another client, or its device is not live. Nothing was written. */
  | { readonly outcome: 'invalid' };

/** Outcome of redeeming an authorization code (`oauth.redeemCode`). */
export type OAuthRedemption =
  /** The code was live and unused: it is used now and the pair is stored. */
  | { readonly outcome: 'redeemed'; readonly code: OAuthCodeRecord; readonly device: TokenRecord }
  /** The code had been used before: the device it made has been revoked in this call (RFC 6749 §4.1.2). */
  | { readonly outcome: 'reused'; readonly deviceId: string }
  /** Unknown, expired, of another client, or its device is not live. Nothing was written. */
  | { readonly outcome: 'invalid' };

/** The OAuth store (ADR-0023). Every write that must not race is one guarded batch (no interactive transactions). */
export interface OAuthStore {
  readonly clients: {
    get(id: string): Promise<OAuthClientRecord | undefined>;
    byClientId(clientId: string): Promise<OAuthClientRecord | undefined>;
    /**
     * Inserts or refreshes a CIMD client from a validated document: on `clientId` conflict the name, redirect URIs,
     * auth method, `fetchedAt` and `staleAt` are replaced (never `disabledAt`, `createdAt` or `id`). Returns the row.
     */
    upsertCimd(
      input: {
        clientId: string;
        name?: string;
        redirectUris: readonly string[];
        authMethod: 'none';
        fetchedAt: number;
        staleAt: number;
      },
      now: number,
    ): Promise<OAuthClientRecord>;
    /**
     * Registers a DCR client while fewer than `maxClients` DCR clients exist (counted in the same statement);
     * otherwise `StorageError('conflict')`. With `opts.audit` the row is written in the same batch.
     */
    registerDcr(
      input: {
        clientId: string;
        name?: string;
        redirectUris: readonly string[];
        authMethod: OAuthClientAuthMethod;
        secretHash?: string;
      },
      now: number,
      opts?: MutationOptions & { maxClients: number },
    ): Promise<OAuthClientRecord>;
    /** Keyset paged, newest first, with the number of live devices of each. */
    list(page?: PageRequest & { kind?: OAuthClientKind }, now?: number): Promise<Page<OAuthClientView>>;
    /** Disables a client and revokes all its live devices in one batch. Returns whether it was enabled. */
    disable(id: string, now: number, opts?: MutationOptions): Promise<boolean>;
    /** Returns whether it was disabled. */
    enable(id: string, opts?: MutationOptions): Promise<boolean>;
    /** Sets `last_used_at` when the stored value is a minute or more behind; best effort, never throws. */
    touch(id: string, now: number): Promise<void>;
  };
  /**
   * Consent (ADR-0023), ONE guarded batch: while the user is enabled, holds a grant on `workspaceId` and has fewer than
   * `maxLiveDevices` live device tokens (the device it replaces does not count), and the client is enabled: revokes the
   * user's live OAuth devices of the same client and workspace, inserts the device (`tokens` row: kind `device`,
   * `oauth_client_id`, a hash nobody holds) and the code. With `opts.audit` the audit row is written in the same batch
   * and only when it applies. `StorageError('conflict')` with message `device-cap` at the cap, `conflict` with
   * `not-allowed` when another guard fails; nothing written.
   */
  consent(
    input: {
      userId: string;
      workspaceId: string;
      clientRowId: string;
      deviceName: string;
      /** SHA-256 hex of 32 random bytes that were thrown away. */
      deviceHash: string;
      deviceExpiresAt: number;
      maxLiveDevices: number;
      /** The device may write (ADR-0024): the person ticked the unticked box on the consent page. Default off. */
      writes?: boolean;
      code: Omit<OAuthCodeRecord, 'deviceId' | 'clientRowId' | 'usedAt'>;
    },
    now: number,
    opts?: MutationOptions,
  ): Promise<{ device: TokenRecord }>;
  /**
   * Redeems a code for `clientRowId` in ONE guarded batch: marks it used only while unused and live and its device is
   * live, and stores the pair for that device. A used code revokes its device. See `OAuthRedemption`.
   */
  redeemCode(
    codeHash: string,
    clientRowId: string,
    pair: OAuthTokenPair,
    now: number,
    opts?: MutationOptions,
  ): Promise<OAuthRedemption>;
  /**
   * The code of that hash in any state (`usedAt`, `expiresAt` tell which), for the checks before redeeming: PKCE,
   * redirect URI, resource. `redeemCode` decides liveness in SQL; a used code must still reach it so reuse is detected.
   */
  getCode(codeHash: string): Promise<OAuthCodeRecord | undefined>;
  /**
   * Rotates a refresh token for `clientRowId` in ONE guarded batch: marks it rotated (storing `graceSealed` until
   * `graceUntil`) only while unrotated, unexpired and its device live, and stores the new pair. Sealed pairs of the same
   * device whose window is over (or whose device is revoked) are cleared in the same batch. See `OAuthRotation`.
   * Replay, code reuse, `revokeByToken`, a client's `disable` and a consent that replaces a device clear the sealed
   * pairs of the devices they revoke.
   * The new refresh token's expiry is capped by the device's.
   */
  rotate(
    refreshHash: string,
    clientRowId: string,
    pair: OAuthTokenPair,
    grace: { sealed: string; until: number },
    now: number,
    opts?: { replayAudit?: NewAuditRecord },
  ): Promise<OAuthRotation>;
  /** A token of that hash (any state), for the revocation endpoint and checks. */
  getToken(hash: string): Promise<OAuthTokenRecord | undefined>;
  /** Revokes the device (family) of a token issued to `clientRowId`. Returns whether a live device was revoked. */
  revokeByToken(
    tokenHash: string,
    clientRowId: string,
    now: number,
    opts?: MutationOptions,
  ): Promise<boolean>;
  /**
   * The MCP access row of a live OAuth access token for a workspace slug: the same joins as `Storage.access` (a live
   * device of an enabled user with a grant on that workspace), reached through the access token. `token` is the device.
   */
  access(accessHash: string, workspaceSlug: string, now: number): Promise<AccessRow | undefined>;
  /** A person's live OAuth devices with their client, newest first (the account screen). */
  devicesForUser(
    userId: string,
    now: number,
    page?: PageRequest,
  ): Promise<Page<{ device: TokenRecord; client: OAuthClientRecord }>>;
  /**
   * Deletes codes expired or used before `before` (so a late second use of a code still finds it and revokes its
   * device), tokens dead before `before` (expired, rotated past grace, or of a revoked device), DCR clients never
   * consented to (`last_used_at` unset; consent sets it) and created before `unusedDcrBefore`, and CIMD clients that are
   * enabled, have no device row and were last used (or created) before `before`; at most `max` rows of each kind.
   * First it clears every sealed grace pair whose window is over at `now` (not bounded by `before`), so no sealed token
   * outlives its grace. Returns how many rows were deleted (cleared blobs are not counted).
   */
  purge(now: number, before: number, unusedDcrBefore: number, max: number): Promise<number>;
}

// ---------------------------------------------------------------------------------------------------------------
// Repositories

/**
 * Options every mutation takes. With `audit`, the audit row is the first statement of the mutation's batch: the
 * change is written only together with its audit row, and not at all when the row cannot be written (P2-09). The
 * admin API always passes it; `targetId` is filled in by the storage for creates when left out.
 */
export interface MutationOptions {
  readonly audit?: NewAuditRecord;
}

/** Compare-and-set on a credential's sealed secret: the write applies only while the stored value is this one. */
export interface SealedGuard {
  readonly expect?: SealedSecret;
}

/** Thrown for unique-key clashes and missing parents; messages name our fields, never values from a request. */
export class StorageError extends Error {
  readonly code: 'conflict' | 'not-found' | 'invalid';
  constructor(code: 'conflict' | 'not-found' | 'invalid', message: string) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
  }
}

export interface Storage {
  /** Runs pending migrations, forward only; idempotent. */
  migrate(): Promise<{ readonly from: number; readonly to: number }>;
  schemaVersion(): Promise<number>;

  readonly users: {
    create(
      input: { name: string; email: string; role: UserRole },
      now: number,
      opts?: MutationOptions,
    ): Promise<UserRecord>;
    get(id: string): Promise<UserRecord | undefined>;
    byEmail(email: string): Promise<UserRecord | undefined>;
    list(page?: PageRequest): Promise<Page<UserRecord>>;
    /** Up to 100 users by id in one query (unknown ids are absent; no order). For rows that show who a record belongs to. */
    getMany(ids: readonly string[]): Promise<UserRecord[]>;
    /**
     * The panel's user search. With `emailPrefix` (1 to 64 printable ASCII characters, lower-cased here) the rows are
     * the emails in that range, in email order, read through the unique email index; otherwise the rows are in creation
     * order like `list`. `role` and `disabled` narrow either. Keyset paged: cost follows the page and the matches
     * walked, never the number of users.
     */
    find(
      query?: PageRequest & { emailPrefix?: string; role?: UserRole; disabled?: boolean },
    ): Promise<Page<UserRecord>>;
    /**
     * With `keepOneOwner`, a patch that demotes or disables an enabled owner applies only while another enabled owner
     * remains (decided in the same statement as the change; otherwise `StorageError('conflict')`).
     */
    update(
      id: string,
      patch: { name?: string; role?: UserRole; disabledAt?: number | null },
      opts?: MutationOptions & { keepOneOwner?: boolean },
    ): Promise<UserRecord>;
    /**
     * Right to erasure, one batch: revokes the user's tokens, deletes their sessions, identities and grants, sets the name to `(erased)`, the
     * email to `erased-<id>@invalid` and `disabledAt` to `now`. Conflict when this would leave no enabled owner.
     * Audit rows keep only the user id.
     */
    erase(id: string, now: number, opts?: MutationOptions): Promise<UserRecord>;
    count(role?: UserRole): Promise<number>;
  };
  /** Sign-in identities (ADR-0022). Every change that removes or demotes a person also removes their sessions. */
  readonly identities: {
    find(provider: IdentityProviderId, subject: string): Promise<IdentityRecord | undefined>;
    byUser(userId: string): Promise<IdentityRecord | undefined>;
    /** Every identity of a user (at most one; a list so callers need not know that). */
    list(userId: string): Promise<IdentityRecord[]>;
    /**
     * Guarded bind: inserts only while the user exists, is enabled and has no identity yet, and `(provider, subject)`
     * is free; both checks are the insert's own conditions, so two concurrent binds make one identity. Otherwise
     * `StorageError('conflict')` and no audit row.
     */
    bind(
      input: { userId: string; provider: IdentityProviderId; subject: string; email: string },
      now: number,
      opts?: MutationOptions,
    ): Promise<IdentityRecord>;
    /**
     * Creates a member and binds the identity in one batch (allow-listed domain, ADR-0022). Conflict when the email or
     * the identity is taken (nothing is written). `audit.user` and `audit.bind` are the two audit rows.
     */
    provision(
      input: { name: string; email: string; provider: IdentityProviderId; subject: string },
      now: number,
      opts?: { audit?: { user: NewAuditRecord; bind: NewAuditRecord } },
    ): Promise<{ user: UserRecord; identity: IdentityRecord }>;
    /** Unbinds: deletes the user's identity and all their sessions in one batch. Returns whether one existed. */
    unbind(userId: string, opts?: MutationOptions): Promise<boolean>;
    /** Records a sign-in (`last_sign_in_at`) and refreshes the stored email. */
    touchSignIn(id: string, now: number, email: string): Promise<void>;
  };
  readonly sessions: {
    /**
     * Makes a session. In the same batch the user's oldest sessions beyond `maxPerUser` (default 20) end. The insert
     * holds only while the user is enabled and the identity is theirs; otherwise undefined and nothing is written.
     */
    create(
      input: Omit<SessionRecord, 'id' | 'createdAt' | 'lastSeenAt'>,
      now: number,
      opts?: MutationOptions & { maxPerUser?: number },
    ): Promise<SessionRecord | undefined>;
    get(id: string): Promise<SessionRecord | undefined>;
    /** A user's sessions, newest first, at most `limit` (the per-user cap keeps the list short). Expired rows may still be among them. */
    recentForUser(userId: string, limit?: number): Promise<SessionRecord[]>;
    /** Sets `last_seen_at` when the stored value is a minute or more behind; best effort, never throws. */
    touch(id: string, now: number): Promise<void>;
    delete(id: string, opts?: MutationOptions): Promise<boolean>;
    /** Ends every session of everyone in one statement (ADR-0039); returns how many. The audit row is always written. */
    deleteAll(opts?: MutationOptions): Promise<number>;
    /** Ends every session of a user; returns how many. */
    deleteForUser(userId: string, opts?: MutationOptions): Promise<number>;
    countForUser(userId: string): Promise<number>;
    /** A person's own sessions, newest first, keyset paged (`/account/sessions`). */
    listForUser(userId: string, page?: PageRequest): Promise<Page<SessionRecord>>;
    /** Ends every session of a user except `keepId`; returns how many. */
    deleteOthersForUser(userId: string, keepId: string, opts?: MutationOptions): Promise<number>;
    /** Deletes sessions past their absolute expiry, or idle since before `idleBefore`; at most `max`; returns how many. */
    purge(now: number, idleBefore: number, max: number): Promise<number>;
  };
  readonly instances: {
    create(
      input: { name: string; apiBase: string; tokenUrl?: string },
      now: number,
      opts?: MutationOptions,
    ): Promise<InstanceRecord>;
    get(id: string): Promise<InstanceRecord | undefined>;
    byName(name: string): Promise<InstanceRecord | undefined>;
    list(page?: PageRequest): Promise<Page<InstanceRecord>>;
    /** Refused (conflict) while a credential or workspace uses it. */
    delete(id: string, opts?: MutationOptions): Promise<void>;
  };
  readonly credentials: {
    /** `id` is chosen by the caller (`newId('crd')`) so the secret can be sealed with it as associated data first. */
    create(
      input: Omit<CredentialRecord, 'createdAt' | 'validation'> & { validation?: CredentialValidation },
      now: number,
      opts?: MutationOptions,
    ): Promise<CredentialRecord>;
    get(id: string): Promise<CredentialRecord | undefined>;
    list(page?: PageRequest & { instanceId?: string }): Promise<Page<CredentialRecord>>;
    /** Like `list` but only the shared credentials of stored workspaces: personal keys (`userId` set) are left out. */
    listShared(page?: PageRequest & { instanceId?: string }): Promise<Page<CredentialRecord>>;
    /**
     * Replaces the sealed secret (rotation re-wrap, or a new key) and optionally its validation. With `expect`, only
     * while the stored sealed value is that one (one statement; the audit row is written only when it applies).
     * Returns whether it applied; `false` means the secret changed meanwhile and nothing was written.
     */
    updateSealed(
      id: string,
      sealed: SealedSecret,
      extra?: { hint?: string; validation?: CredentialValidation },
      opts?: MutationOptions & SealedGuard,
    ): Promise<boolean>;
    /** Writes only the validation. With `expect`, only while the stored sealed value is that one. Returns whether it applied. */
    setValidation(
      id: string,
      validation: CredentialValidation,
      opts?: MutationOptions & SealedGuard,
    ): Promise<boolean>;
    /** Credentials whose sealed secret uses a master key version other than `kv`, keyset paged (rotation). */
    listNotWrappedWith(kv: number, page?: PageRequest): Promise<Page<CredentialRecord>>;
    /** How many credentials are on a master key version other than `kv`. */
    countNotWrappedWith(kv: number): Promise<number>;
    /** Refused (conflict) while a workspace uses it. */
    delete(id: string, opts?: MutationOptions): Promise<void>;
  };
  readonly workspaces: {
    create(input: NewWorkspace, now: number, opts?: MutationOptions): Promise<WorkspaceRecord>;
    get(id: string): Promise<WorkspaceRecord | undefined>;
    bySlug(slug: string): Promise<WorkspaceRecord | undefined>;
    list(page?: PageRequest): Promise<Page<WorkspaceRecord>>;
    update(
      id: string,
      patch: Partial<
        Pick<
          WorkspaceRecord,
          | 'name'
          | 'groups'
          | 'customerData'
          | 'accounting'
          | 'locale'
          | 'writes'
          | 'writesExperimental'
          | 'approvalPolicy'
        >
      > & { quotas?: QuotaPatch<QuotaSettings> },
      opts?: MutationOptions,
    ): Promise<WorkspaceRecord>;
    /** Deletes its grants and revokes its device tokens in the same batch. */
    delete(id: string, now: number, opts?: MutationOptions): Promise<void>;
  };
  readonly grants: {
    /** Conflict when the user already has a grant on the workspace. */
    create(input: NewGrant, now: number, opts?: MutationOptions): Promise<GrantRecord>;
    get(id: string): Promise<GrantRecord | undefined>;
    list(page?: PageRequest & { workspaceId?: string; userId?: string }): Promise<Page<GrantRecord>>;
    update(
      id: string,
      patch: Partial<Pick<GrantRecord, 'groups' | 'customerData' | 'accounting' | 'writes'>> & {
        shopIds?: readonly number[] | null;
        quotas?: QuotaPatch<GrantQuotaSettings>;
      },
      opts?: MutationOptions,
    ): Promise<GrantRecord>;
    /** Revokes the user's device tokens for that workspace in the same batch. */
    delete(id: string, now: number, opts?: MutationOptions): Promise<void>;
  };
  /** Configuration import (ADR-0031). */
  readonly config: {
    /**
     * ONE batch: every statement or none. A name taken, or a record of `expect` gone or changed meanwhile, fails it
     * (`StorageError('conflict')`).
     */
    apply(changes: ConfigChanges, now: number): Promise<void>;
  };
  readonly tokens: {
    /**
     * With `maxLive`, the token is made only while the user holds fewer live tokens of this kind, counted in the
     * same statement as the insert; otherwise `StorageError('conflict')` and no audit row.
     */
    create(input: NewToken, now: number, opts?: MutationOptions & { maxLive?: number }): Promise<TokenRecord>;
    get(id: string): Promise<TokenRecord | undefined>;
    byHash(hash: string): Promise<TokenRecord | undefined>;
    list(
      page?: PageRequest & { userId?: string; workspaceId?: string; kind?: TokenKind },
    ): Promise<Page<TokenRecord>>;
    /** Live (not revoked, not expired) tokens of a user, for the per-user cap. */
    countLive(userId: string, kind: TokenKind, now: number): Promise<number>;
    revoke(id: string, now: number, opts?: MutationOptions): Promise<void>;
    /** Deletes tokens revoked or expired before `before`, at most `max` per call; returns how many. */
    purgeDead(before: number, max: number): Promise<number>;
    /** Best effort, at most once a minute per token (callers throttle); never fails a request. */
    touch(id: string, now: number): Promise<void>;
  };
  readonly audit: {
    append(row: NewAuditRecord): Promise<AuditRecord>;
    /** Newest first; `after` continues below a seq. */
    list(
      page?: PageRequest & { workspaceId?: string; userId?: string; since?: number },
    ): Promise<Page<AuditRecord>>;
    /** Deletes rows older than `before`, at most `max` per call; returns how many. */
    purge(before: number, max: number): Promise<number>;
    /**
     * Newest first within a required time range, filtered by exact column values (P4-05). Cost is bounded by
     * `scanCap` index entries per call whatever the filters (see `sql-storage.ts`).
     */
    search(q: AuditSearch): Promise<AuditSearchPage>;
    /**
     * Tool-call statistics of `from <= at < to`: one pass over at most `scanCap` rows (default 10000, max 50000) of
     * kind `tool`, grouped per workspace, tool and user, the busiest `top` (default 10, max 50) of each.
     */
    usage(q: { from: number; to: number; top?: number; scanCap?: number }): Promise<UsageReport>;
  };
  /** Names for ids, in batches (never one lookup per row). At most 200 ids of each kind. */
  readonly directory: {
    names(ids: { users?: readonly string[]; workspaces?: readonly string[] }): Promise<DirectoryNames>;
  };
  /**
   * What a person sees in `/account` (P4-06, P4-07): their grants with the workspace and, for a personal workspace,
   * their own key. Oldest grant first, keyset paged. `personalOnly` keeps personal workspaces only.
   */
  readonly account: {
    workspaces(
      userId: string,
      page?: PageRequest & { personalOnly?: boolean },
    ): Promise<Page<AccountWorkspace>>;
  };
  /** Personal keys (ADR-0022, P4-07): a credential owned by one person, pointed at by their grant. */
  readonly personalKeys: {
    /**
     * ONE guarded batch: while the grant `grantId` belongs to `userId`, is on `workspaceId`, the workspace is personal
     * with exactly this instance and role, and the grant still points at `replaces` (or at nothing), inserts the
     * credential (owned by `userId`), points the grant at it and deletes the replaced one. The person holds at most
     * `maxPerUser` keys (a replacement does not add one). With `opts.audit` the audit row is written in the same batch
     * and only when it applies. `StorageError('conflict')` when the guard does not hold, nothing written.
     */
    set(
      input: {
        readonly grantId: string;
        readonly userId: string;
        readonly workspaceId: string;
        readonly instanceId: string;
        readonly role: Role;
        /** The credential the grant points at now, if any. */
        readonly replaces?: string;
        readonly maxPerUser: number;
        readonly credential: {
          readonly id: string;
          readonly name: string;
          readonly authKind: AuthKind;
          readonly sealed: SealedSecret;
          readonly hint: string;
          readonly validation?: CredentialValidation;
        };
      },
      now: number,
      opts?: MutationOptions,
    ): Promise<CredentialRecord>;
    /** Unpoints the grant and deletes its credential in one batch. Returns false when the grant has no key of that person. */
    remove(grantId: string, userId: string, opts?: MutationOptions): Promise<boolean>;
    /** How many personal keys a person holds. */
    count(userId: string): Promise<number>;
  };
  /** Everything one MCP request needs (P2-04), in one round trip: a live token of this hash for this workspace slug,
   * an enabled user, a grant of that user on that workspace. Undefined when any part is missing. Expiry and
   * revocation are checked by the caller against `now` too (defence in depth). */
  access(tokenHash: string, workspaceSlug: string, now: number): Promise<AccessRow | undefined>;
  /** OAuth for MCP clients (ADR-0023). */
  readonly oauth: OAuthStore;
  readonly limits: LimitStore;
  /** Per-grant quota counters (ADR-0028). */
  readonly quotas: QuotaStore;
  /** MCP task records (ADR-0030). */
  readonly tasks: TaskStoreRecords;
  /** Pending writes of opt-in writes (ADR-0024). */
  readonly pendingWrites: PendingWriteStore;
  /** Key-value settings of the server (audit retention days, owner bootstrapped). */
  readonly settings: {
    get(key: string): Promise<string | undefined>;
    set(key: string, value: string, opts?: MutationOptions): Promise<void>;
  };
  /**
   * The one-time bootstrap code of the first owner (ADR-0021): only the SHA-256 hash of the code and its expiry are
   * stored, in the `settings` row `bootstrap.code`. `Cloudflare setup` writes that row with SQL; `issue` is the same
   * write for tests and tools.
   */
  readonly bootstrap: {
    /** Replaces any earlier code. `hash` is 64 lower-case hex characters; `expiresAt` is epoch milliseconds. */
    issue(hash: string, expiresAt: number): Promise<void>;
    /**
     * Single use: deletes the code in one conditional statement that holds only while the hash matches, the code has
     * not expired and no owner exists yet; with `opts.audit` the audit row is written in the same batch and only when
     * the delete applies. Returns whether this call consumed it. Of two concurrent calls at most one returns true.
     */
    consume(hash: string, now: number, opts?: MutationOptions): Promise<boolean>;
    /**
     * The whole first-owner step in ONE atomic batch: while the code is valid and no owner exists, creates the owner
     * (`name`, `email`) and their admin token and deletes the code, with the audit rows `bootstrap.consume`,
     * `owner.bootstrap` and `token.create` in the same batch. All or nothing: if any statement fails (for example the
     * email is taken) nothing is written and the code stays usable. Returns undefined when the code is not valid.
     */
    claim(
      input: {
        hash: string;
        name: string;
        email: string;
        tokenHash: string;
        tokenExpiresAt: number;
        requestId?: string;
      },
      now: number,
    ): Promise<{ user: UserRecord; token: TokenRecord } | undefined>;
    /**
     * The first owner through sign-in (ADR-0022): ONE guarded batch that, while the code is valid and no owner exists,
     * writes the audit row `setup.redeem`, creates the owner from the identity's verified email and name, binds the
     * identity (audit `identity.bind`) and deletes the code (the same guard as `consume`). Of two concurrent calls at
     * most one succeeds. Undefined when the code is not valid; a thrown `conflict` (email or identity taken) writes
     * nothing and leaves the code usable.
     */
    claimWithIdentity(
      input: {
        hash: string;
        name: string;
        email: string;
        provider: IdentityProviderId;
        subject: string;
        requestId?: string;
      },
      now: number,
    ): Promise<{ user: UserRecord; identity: IdentityRecord } | undefined>;
    /** Deletes an expired code (or one left behind by an owner that exists now). Returns whether a row went. */
    purge(now: number): Promise<boolean>;
  };
  close(): Promise<void>;
}
