// SPDX-License-Identifier: Apache-2.0
// What a credential is (P2-13): does it authenticate, is it an operator or a shop credential, which shop. Used when a
// team server saves a credential, and by `whoami`'s kind of check. Cheap reads only: at most 2 requests (`PROBE_COST`).
// The result holds codes and numbers, never text from Mirakl (it is stored and shown without the untrusted envelope).
import type { ToolContext } from '../context.ts';
import { ErrorCode, isMbError } from '../errors.ts';
import { callMirakl } from './client.ts';
import type { Connection, Role } from './connection.ts';
import { num } from './normalize.ts';
import { ACCOUNT, SHOPS } from './operations.ts';

/** Same shape as the storage package's `CredentialValidation`. */
export interface CredentialProbe {
  /** ok: authenticated and the role matched; mismatch: authenticated as the other role; failed: refused (401, or no
   * role fits); unknown: could not tell (network, 5xx, timeout, API not enabled, budget). */
  readonly status: 'ok' | 'mismatch' | 'failed' | 'unknown';
  readonly detectedRole?: Role;
  /** For a shop credential: the shop it belongs to. */
  readonly shopId?: number;
  /** An `MB_*` code when the probe did not simply succeed. */
  readonly errorCode?: string;
  readonly checkedAt: number;
}

/** Upstream requests one probe makes at most: the declared role's read, then the other role's. */
export const PROBE_COST = 2;

type Look =
  | { readonly kind: 'yes'; readonly shopId?: number }
  | { readonly kind: 'no'; readonly code: string }
  | { readonly kind: 'refused' }
  | { readonly kind: 'unknown'; readonly code: string };

/** One read as `role`: the shop's own account (A01) or one shop of the marketplace (S20). */
async function look(ctx: ToolContext, conn: Connection, role: Role): Promise<Look> {
  // Same credential, asked as the other role: only the operation changes (roles gate which APIs may be called).
  const asRole: Connection = role === conn.role ? conn : { ...conn, role };
  try {
    if (role === 'seller') {
      const body = (await callMirakl(ctx, asRole, ACCOUNT, {}, { fresh: true })).data;
      const shopId =
        body !== null && typeof body === 'object'
          ? num((body as Record<string, unknown>)['shop_id'])
          : undefined;
      return { kind: 'yes', ...(shopId === undefined ? {} : { shopId }) };
    }
    await callMirakl(ctx, asRole, SHOPS, { query: { max: 1 } }, { fresh: true });
    return { kind: 'yes' };
  } catch (error) {
    if (!isMbError(error)) return { kind: 'unknown', code: ErrorCode.Internal };
    if (error.code === ErrorCode.UpstreamAuth) return { kind: 'refused' };
    // 403: the credential is known but this API is not for it. 404 could be an API that is not enabled.
    if (error.code === ErrorCode.UpstreamForbidden) return { kind: 'no', code: error.code };
    return { kind: 'unknown', code: error.code };
  }
}

/**
 * Probes `conn` with the read of its declared role first, and only when that is forbidden with the other role's read.
 * A refused credential (401) is `failed`; a credential that works as the other role only is `mismatch` (with the role
 * found and, for a shop key, its shop); neither role working (403 both) is `failed`; anything else that stops the
 * probe (network, 5xx, timeout, 404, exhausted budget) is `unknown`. Spends at most {@link PROBE_COST} requests.
 */
export async function probeCredential(ctx: ToolContext, conn: Connection): Promise<CredentialProbe> {
  const checkedAt = ctx.clock.now();
  const declared = await look(ctx, conn, conn.role);
  if (declared.kind === 'yes')
    return {
      status: 'ok',
      detectedRole: conn.role,
      ...(declared.shopId === undefined ? {} : { shopId: declared.shopId }),
      checkedAt,
    };
  if (declared.kind === 'refused') return { status: 'failed', errorCode: ErrorCode.UpstreamAuth, checkedAt };
  if (declared.kind === 'unknown') return { status: 'unknown', errorCode: declared.code, checkedAt };
  const other: Role = conn.role === 'seller' ? 'operator' : 'seller';
  const second = await look(ctx, conn, other);
  if (second.kind === 'yes')
    return {
      status: 'mismatch',
      detectedRole: other,
      ...(second.shopId === undefined ? {} : { shopId: second.shopId }),
      checkedAt,
    };
  if (second.kind === 'no') return { status: 'failed', errorCode: declared.code, checkedAt };
  if (second.kind === 'refused') return { status: 'failed', errorCode: ErrorCode.UpstreamAuth, checkedAt };
  return { status: 'unknown', errorCode: second.code, checkedAt };
}
