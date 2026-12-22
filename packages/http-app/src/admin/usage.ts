// SPDX-License-Identifier: Apache-2.0
// The usage view of quotas (ADR-0028): for a page of a workspace's grants, the quota that applies to each and what it
// used of it in the current UTC day and month. Shared by the admin API and the panel. Three queries whatever the size.
import {
  effectiveQuotas,
  type GrantRecord,
  NO_USAGE,
  type PageRequest,
  type QuotaCounts,
  type QuotaSettings,
  quotaPeriods,
  type UserRecord,
  type WorkspaceRecord,
} from '@mirakl-bridge/storage';
import { notFound } from './errors.ts';
import type { OpContext } from './ops.ts';

export interface GrantUsage {
  readonly grant: GrantRecord;
  readonly user?: UserRecord | undefined;
  /** The quotas that apply to this grant (override over workspace default). Empty: none, and nothing is counted. */
  readonly quotas: QuotaSettings;
  /** Absent when no quota applies. */
  readonly usage?: QuotaCounts | undefined;
}

export interface WorkspaceUsage {
  readonly workspace: WorkspaceRecord;
  readonly items: readonly GrantUsage[];
  readonly next?: string | undefined;
  readonly dayResetsAt: number;
  readonly monthResetsAt: number;
}

export async function workspaceUsage(
  q: OpContext,
  workspaceId: string,
  page: PageRequest,
): Promise<WorkspaceUsage> {
  const { storage } = q.deps;
  const workspace = await storage.workspaces.get(workspaceId);
  if (workspace === undefined) throw notFound('workspace');
  const grants = await storage.grants.list({ ...page, workspaceId });
  const limits = grants.items.map((g) => effectiveQuotas(workspace.quotas, g.quotas));
  const counted = grants.items.filter((_, i) => Object.keys(limits[i] as QuotaSettings).length > 0);
  const counts = await storage.quotas.usage(
    counted.map((g) => g.id),
    q.now,
  );
  const users = new Map(
    (await storage.users.getMany(grants.items.map((g) => g.userId))).map((u) => [u.id, u]),
  );
  const periods = quotaPeriods(q.now);
  return {
    workspace,
    items: grants.items.map((grant, i) => {
      const quotas = limits[i] as QuotaSettings;
      return {
        grant,
        user: users.get(grant.userId),
        quotas,
        ...(Object.keys(quotas).length === 0 ? {} : { usage: counts.get(grant.id) ?? NO_USAGE }),
      };
    }),
    next: grants.next,
    dayResetsAt: periods.nextDay,
    monthResetsAt: periods.nextMonth,
  };
}
