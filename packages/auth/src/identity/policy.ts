// SPDX-License-Identifier: Apache-2.0
// Who may sign in (ADR-0022, invite plus domain allowlist). An identity is `(provider, subject)`; a person has at most
// one. In order:
//  1. a bound identity signs its person in (refused when they are disabled);
//  2. a verified email equal to an existing person's email, with that person having no identity yet, binds the
//     identity to them (the admin who created the person invited them) and signs them in;
//  3. on a server with no owner yet, anything else goes to `/auth/setup` (the one-time code makes the first owner);
//  4. a verified email whose domain is allow-listed and that matches no person creates a member (never an admin or an
//     owner) and binds the identity;
//  5. anything else is refused.
// The reasons below are for logs and tests only: the browser sees the same page, and the audit row the same fields,
// for every refusal.
import type { IdentityRecord, NewAuditRecord, Storage, UserRecord } from '@mirakl-bridge/storage';
import { StorageError } from '@mirakl-bridge/storage';
import type { VerifiedIdentity } from './types.ts';

export type RefusalReason = 'user-disabled' | 'email-has-other-identity' | 'not-invited' | 'conflict';

export type SignInOutcome =
  | {
      readonly kind: 'ok';
      readonly user: UserRecord;
      readonly identity: IdentityRecord;
      readonly how: 'bound' | 'bind-by-email' | 'provisioned';
    }
  /** No person matches and no owner exists: the setup form asks for the one-time code. */
  | { readonly kind: 'setup' }
  | { readonly kind: 'refused'; readonly reason: RefusalReason };

const MAX_NAME = 100;

/** A display name from the provider: no control characters, collapsed spaces, at most 100 characters. */
export function sanitizeName(displayName: string | null, email: string): string {
  const cleaned = (displayName ?? '')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME)
    .trim();
  if (cleaned !== '') return cleaned;
  return (email.split('@')[0] ?? 'Member').slice(0, MAX_NAME) || 'Member';
}

export const emailDomain = (email: string): string => email.slice(email.lastIndexOf('@') + 1).toLowerCase();

export interface SignInPolicy {
  readonly allowDomains: readonly string[];
}

export interface SignInContext {
  readonly now: number;
  readonly requestId?: string;
}

const isConflict = (e: unknown): boolean => e instanceof StorageError && e.code === 'conflict';

export async function resolveSignIn(
  storage: Storage,
  who: VerifiedIdentity,
  policy: SignInPolicy,
  ctx: SignInContext,
): Promise<SignInOutcome> {
  const audit = (action: string, userId?: string): NewAuditRecord => ({
    at: ctx.now,
    kind: 'admin',
    action,
    outcome: 'ok',
    ...(userId === undefined ? {} : { userId }),
    ...(ctx.requestId === undefined ? {} : { requestId: ctx.requestId }),
  });

  /** A bound identity of this provider and subject, signed in unless its person is gone or disabled. */
  const bound = async (): Promise<SignInOutcome | undefined> => {
    const identity = await storage.identities.find(who.provider, who.subject);
    if (identity === undefined) return undefined;
    const user = await storage.users.get(identity.userId);
    if (user === undefined || user.disabledAt !== undefined)
      return { kind: 'refused', reason: 'user-disabled' };
    return { kind: 'ok', user, identity, how: 'bound' };
  };

  const first = await bound();
  if (first !== undefined) return first;

  const existing = await storage.users.byEmail(who.email);
  if (existing !== undefined) {
    if (existing.disabledAt !== undefined) return { kind: 'refused', reason: 'user-disabled' };
    if ((await storage.identities.byUser(existing.id)) !== undefined)
      return { kind: 'refused', reason: 'email-has-other-identity' };
    try {
      const identity = await storage.identities.bind(
        { userId: existing.id, provider: who.provider, subject: who.subject, email: who.email },
        ctx.now,
        { audit: audit('identity.bind', existing.id) },
      );
      return { kind: 'ok', user: existing, identity, how: 'bind-by-email' };
    } catch (e) {
      if (!isConflict(e)) throw e;
      // A concurrent first sign-in of the same person won the bind: if it was this identity, sign in with it.
      const raced = await bound();
      return raced ?? { kind: 'refused', reason: 'conflict' };
    }
  }

  if ((await storage.users.count('owner')) === 0) return { kind: 'setup' };

  if (policy.allowDomains.includes(emailDomain(who.email))) {
    try {
      const out = await storage.identities.provision(
        {
          name: sanitizeName(who.displayName, who.email),
          email: who.email,
          provider: who.provider,
          subject: who.subject,
        },
        ctx.now,
        { audit: { user: audit('user.create'), bind: audit('identity.bind') } },
      );
      return { kind: 'ok', user: out.user, identity: out.identity, how: 'provisioned' };
    } catch (e) {
      if (!isConflict(e)) throw e;
      const raced = await bound();
      return raced ?? { kind: 'refused', reason: 'conflict' };
    }
  }
  return { kind: 'refused', reason: 'not-invited' };
}
