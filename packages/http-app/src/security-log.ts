// SPDX-License-Identifier: Apache-2.0
// Refusals worth a trace (P9-13, ASVS 16.3.2 and 16.3.3): one `warn` line, and for a signed-in person one `refused`
// audit row. Both are throttled, so that hammering a refusal cannot flood the log, the database or the memory: at most
// one line per subject and minute (which counts the ones held back), at most one row per subject and minute across
// processes. A subject is the event, or the action with the person, the admin token and, for a role refusal, the route.
// Nothing here ever takes a value of the request: events, routes and fields are our own words and ids of our own
// records. No addresses.
import { appendAudit } from './audit.ts';
import type { AppDeps } from './deps.ts';
import { createLineThrottle, suppressedField } from './line-throttle.ts';

const WINDOW_MS = 60_000;

/** Refusals of a caller nobody identified. A fixed list: it is the throttle's key. */
export type AnonymousRefusal = 'host' | 'origin' | 'plain-http' | 'setup-csrf';

export interface KnownRefusal {
  /** The audit action, ours: `role.refused`, `csrf.refused`, `<resource>.read`. */
  readonly action: string;
  readonly kind: 'auth' | 'admin';
  readonly userId: string;
  /** The admin token's row id, when the caller came with one. */
  readonly tokenId?: string;
  readonly errorCode: string;
  readonly requestId: string;
}

export interface SecurityLog {
  /** A line only: there is no person to put in a row, and no database write for someone unauthenticated. */
  anonymous(event: AnonymousRefusal, message: string): void;
  /** A line and a row. Never fails: a refusal is answered the same whether or not it could be recorded. */
  refused(refusal: KnownRefusal, message: string, fields?: Readonly<Record<string, string>>): Promise<void>;
}

export function createSecurityLog(deps: Pick<AppDeps, 'logger' | 'clock' | 'storage'>): SecurityLog {
  const { logger, clock, storage } = deps;
  const throttle = createLineThrottle(clock);
  return {
    anonymous(event, message) {
      const held = throttle(event);
      if (held !== undefined) logger.warn(message, { event, ...suppressedField(held) });
    },
    async refused(refusal, message, fields = {}) {
      const { action, kind, userId, tokenId, errorCode, requestId } = refusal;
      // Ids of our records and our route patterns, so the number of subjects is bounded by what exists.
      const route = action === 'csrf.refused' ? undefined : fields['route'];
      const subject = `${action}:${userId}:${tokenId ?? ''}:${route ?? ''}`;
      const held = throttle(subject);
      if (held === undefined) return;
      logger.warn(message, {
        event: action,
        userId,
        ...(tokenId === undefined ? {} : { authId: tokenId }),
        requestId,
        ...fields,
        ...suppressedField(held),
      });
      try {
        const now = clock.now();
        if (!(await storage.limits.hit(`sev:${subject}`, 1, WINDOW_MS, now)).allowed) return;
        await appendAudit(storage, logger, {
          at: now,
          kind,
          action,
          outcome: 'refused',
          userId,
          ...(tokenId === undefined ? {} : { tokenId }),
          errorCode,
          requestId,
        });
      } catch (error) {
        logger.error('could not record a refusal', { requestId, error });
      }
    },
  };
}
