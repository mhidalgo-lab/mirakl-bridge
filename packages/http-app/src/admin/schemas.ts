// SPDX-License-Identifier: Apache-2.0
// Request shapes of the admin API. Every object is strict (unknown keys are refused). Our own refinements carry
// messages that never contain input.
import { MAX_SHOP_ALLOWLIST, TOOL_GROUPS } from '@mirakl-bridge/core';
import { MAX_QUOTA } from '@mirakl-bridge/storage';
import { z } from 'zod';

const NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const LOCALE_RE = /^[a-z]{2,3}(?:_[A-Z]{2})?$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const label = (what: string) =>
  z.string().refine((s) => NAME_RE.test(s), {
    message: `must be 1 to 32 lower-case letters, digits, "-" or "_", starting with a letter (${what})`,
  });

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !CONTROL_RE.test(s), { message: 'must not contain control characters' });

export const email = z
  .string()
  .trim()
  .max(254)
  .transform((s) => s.toLowerCase())
  .refine((s) => EMAIL_RE.test(s), { message: 'must be an email address' });

export const userName = text(200);

const groups = z
  .array(
    z.enum(TOOL_GROUPS.filter((g) => g !== 'writes') as [string, ...string[]], {
      error: 'must name tool groups that exist (the writes group is reserved)',
    }),
  )
  .max(TOOL_GROUPS.length)
  .refine((l) => new Set(l).size === l.length, { message: 'must not repeat a group' });

const id = z.string().regex(/^[a-z]{3}_[a-z2-7]{26}$/, { message: 'must be a record id' });
const shopId = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const shopIds = z
  .array(shopId)
  .min(1)
  .max(MAX_SHOP_ALLOWLIST)
  .refine((l) => new Set(l).size === l.length, { message: 'must not repeat a shop' });
const locale = z.string().refine((s) => LOCALE_RE.test(s), { message: 'must look like en_US' });

// Quotas (ADR-0028), field by field: in a change, a field left out is kept and `null` removes it.
const quota = z.number().int().min(1).max(MAX_QUOTA);
const quotaObject = <S extends z.ZodType>(value: S) =>
  z.strictObject({
    callsPerDay: value.optional(),
    callsPerMonth: value.optional(),
    upstreamPerDay: value.optional(),
    upstreamPerMonth: value.optional(),
  });
/** A grant may also lift the workspace's default for one person. */
const grantQuota = z.union([quota, z.literal('unlimited')], {
  error: 'must be a whole number from 1, or "unlimited"',
});

// ---- bodies ---------------------------------------------------------------------------------------------------

export const UserCreate = z.strictObject({
  name: userName,
  email,
  role: z.enum(['owner', 'admin', 'member']).default('member'),
});

export const UserPatch = z
  .strictObject({
    name: userName.optional(),
    role: z.enum(['owner', 'admin', 'member']).optional(),
    disabled: z.boolean().optional(),
  })
  .refine((o) => Object.keys(o).length > 0, { message: 'send at least one field to change' });

export const InstanceCreate = z.strictObject({
  name: label('instance name'),
  apiBase: z.string().trim().min(1).max(300),
  environment: z.enum(['production', 'test', 'preprod', 'dev']).optional(),
  tokenUrl: z.string().trim().min(1).max(300).optional(),
});

const secret = z
  .string()
  .min(8)
  .max(2048)
  .refine((s) => !/\s/.test(s), { message: 'must not contain spaces or line breaks' });

export const CredentialCreate = z
  .strictObject({
    instanceId: id,
    name: label('credential name'),
    role: z.enum(['operator', 'seller']),
    authKind: z.enum(['api-key', 'bearer', 'oauth2']),
    /** The API key, bearer token or OAuth client secret. Wrapped in `Secret` at once; never returned. */
    secret,
    clientId: z.string().min(1).max(200).optional(),
    shopId: shopId.optional(),
  })
  .superRefine((o, ctx) => {
    if (o.authKind === 'oauth2' && o.clientId === undefined)
      ctx.addIssue({ code: 'custom', path: ['clientId'], message: 'is required for oauth2' });
    if (o.authKind !== 'oauth2' && o.clientId !== undefined)
      ctx.addIssue({ code: 'custom', path: ['clientId'], message: 'only applies to oauth2' });
  });

export const SecretReplace = z.strictObject({ secret });

export const WorkspaceCreate = z.strictObject({
  slug: z.string().refine((s) => SLUG_RE.test(s), {
    message: 'must be 1 to 40 lower-case letters, digits or "-", not starting or ending with "-"',
  }),
  name: text(200),
  /** `personal` (ADR-0022): an instance and a role, each person's own key in their grant. */
  mode: z.enum(['stored', 'pass-through', 'personal']).default('stored'),
  instanceId: id,
  credentialId: id.optional(),
  /** Pass-through and personal: the role callers' keys must have. */
  role: z.enum(['operator', 'seller']).optional(),
  groups,
  customerData: z.boolean().default(false),
  accounting: z.boolean().default(false),
  /** Opt-in writes (ADR-0024), owner-only to turn on. */
  writes: z.boolean().default(false),
  writesExperimental: z.boolean().default(false),
  approvalPolicy: z.enum(['panel', 'client']).default('panel'),
  locale: locale.optional(),
  quotas: quotaObject(quota).optional(),
});

/** The panel and the REST API accept the same shape (all three modes). */
export const PanelWorkspaceCreate = WorkspaceCreate;

export const WorkspacePatch = z
  .strictObject({
    name: text(200).optional(),
    groups: groups.optional(),
    customerData: z.boolean().optional(),
    accounting: z.boolean().optional(),
    writes: z.boolean().optional(),
    writesExperimental: z.boolean().optional(),
    approvalPolicy: z.enum(['panel', 'client']).optional(),
    locale: locale.optional(),
    quotas: quotaObject(quota.nullable()).optional(),
  })
  .refine((o) => Object.keys(o).length > 0, { message: 'send at least one field to change' });

export const GrantCreate = z.strictObject({
  workspaceId: id,
  userId: id,
  groups,
  customerData: z.boolean().default(false),
  accounting: z.boolean().default(false),
  writes: z.boolean().default(false),
  shopIds: shopIds.optional(),
  quotas: quotaObject(grantQuota).optional(),
});

export const GrantPatch = z
  .strictObject({
    groups: groups.optional(),
    customerData: z.boolean().optional(),
    accounting: z.boolean().optional(),
    writes: z.boolean().optional(),
    /** `null` clears the allowlist (every shop). */
    shopIds: shopIds.nullable().optional(),
    quotas: quotaObject(grantQuota.nullable()).optional(),
  })
  .refine((o) => Object.keys(o).length > 0, { message: 'send at least one field to change' });

export const TokenCreate = z.strictObject({
  kind: z.enum(['device', 'admin']).default('device'),
  userId: id,
  workspaceId: id.optional(),
  name: text(100),
  /** A device token may write only when asked for (ADR-0024); the grant must allow writes. */
  writes: z.boolean().default(false),
  expiresInDays: z.number().int().min(1).max(365).optional(),
});

export const OAuthSettingsPatch = z.strictObject({ dcr: z.boolean() });

export const AuditPurge = z.strictObject({
  /** Epoch milliseconds; rows older than this go. Default: now minus the retention setting. */
  before: z.number().int().min(0).optional(),
});

// ---- queries --------------------------------------------------------------------------------------------------

const intText = z.string().regex(/^\d{1,16}$/, { message: 'must be a whole number' });
const pagingKeys = {
  limit: z
    .string()
    .regex(/^\d{1,3}$/, { message: 'must be a whole number from 1 to 100' })
    .transform(Number)
    .refine((n) => n >= 1 && n <= 100, { message: 'must be a whole number from 1 to 100' })
    .optional(),
  after: z.string().min(1).max(512).optional(),
};

export const PageQuery = z.strictObject(pagingKeys);
export const CredentialQuery = z.strictObject({ ...pagingKeys, instanceId: id.optional() });
export const GrantQuery = z.strictObject({
  ...pagingKeys,
  workspaceId: id.optional(),
  userId: id.optional(),
});
export const TokenQuery = z.strictObject({
  ...pagingKeys,
  userId: id.optional(),
  workspaceId: id.optional(),
  kind: z.enum(['device', 'admin']).optional(),
});
export const AuditQuery = z.strictObject({
  ...pagingKeys,
  workspace: id.optional(),
  user: id.optional(),
  since: intText.transform(Number).optional(),
});

export const IdParam = id;
