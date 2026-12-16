// SPDX-License-Identifier: Apache-2.0
// What a panel handler can read after `requireSession`: `c.get('session')`.

export type PanelRole = 'owner' | 'admin' | 'member';

/** The signed-in person and their browser session. Read fresh from storage on every request (role changes apply at once). */
export interface PanelSession {
  readonly sessionId: string;
  readonly userId: string;
  readonly name: string;
  readonly role: PanelRole;
  /** The CSRF token of this session: put it in every form as `_csrf` (or send `X-CSRF-Token`). */
  readonly csrf: string;
  /** When the person last proved who they are (epoch ms); sensitive actions need it under ten minutes old. */
  readonly authenticatedAt: number;
}
