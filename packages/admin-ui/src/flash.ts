// SPDX-License-Identifier: Apache-2.0
// Flash messages across Post/Redirect/Get without storage (P4-03). The redirect carries a short code in the query
// (`?flash=saved`); the next GET maps it to a fixed message from the catalogue below. Free text never travels: an unknown
// or repeated code shows nothing, so a crafted link can only make the panel say one of its own sentences. A flash shows
// again on reload of that URL, which is harmless (the sentences describe no secret).
import { localHref } from './href.ts';

export type FlashKind = 'success' | 'info' | 'error';

export interface FlashMessage {
  readonly kind: FlashKind;
  readonly text: string;
}

/** Query parameter that carries the code. */
export const FLASH_PARAM = 'flash';

/** Every flash message the panel can show, by code. Screens add theirs here. */
export const FLASH_MESSAGES = {
  saved: { kind: 'success', text: 'Saved.' },
  created: { kind: 'success', text: 'Created.' },
  deleted: { kind: 'success', text: 'Deleted.' },
  revoked: { kind: 'success', text: 'Revoked. It stopped working at once.' },
  disabled: { kind: 'success', text: 'Disabled.' },
  enabled: { kind: 'success', text: 'Enabled.' },
  erased: {
    kind: 'success',
    text: 'Erased. The name and email were replaced; tokens, grants, sessions and sign-in were removed.',
  },
  unbound: {
    kind: 'success',
    text: 'Sign-in identity removed and sessions ended. Their next sign-in binds again by email.',
  },
  sessions_ended: { kind: 'success', text: 'Sessions ended. The person must sign in again.' },
  own_role: { kind: 'error', text: 'You cannot change your own role. Ask another owner.' },
  confirm_needed: { kind: 'error', text: 'Tick the box to confirm. Nothing changed.' },
  own_sessions_ended: { kind: 'success', text: 'Your other sessions were signed out.' },
  validated: { kind: 'info', text: 'Checked against the Mirakl instance. The result is below.' },
  last_owner: {
    kind: 'error',
    text: 'That would leave the server without an active owner. Make another person an owner first. Nothing changed.',
  },
  invalid: { kind: 'error', text: 'Some of what you entered is not valid. Check it and try again.' },
  not_found: { kind: 'error', text: 'That item no longer exists.' },
  not_allowed: { kind: 'error', text: 'Your role does not allow that.' },
  conflict: { kind: 'error', text: 'That conflicts with the current state. Check it and try again.' },
  rate_limited: { kind: 'error', text: 'Too many requests. Wait a minute and try again.' },
  unavailable: {
    kind: 'error',
    text: 'The service is unavailable right now. Nothing changed. Try again in a moment.',
  },
  failed: { kind: 'error', text: 'That did not work. Try again in a moment.' },
  // Resources (P4-04).
  instance_url_refused: {
    kind: 'error',
    text: 'The server policy does not allow that instance address. Nothing was added.',
  },
  pass_through_off: {
    kind: 'error',
    text: 'Pass-through workspaces are turned off on this server. Nothing was added.',
  },
  credential_rejected: {
    kind: 'error',
    text: 'The instance did not accept that key. Check the key, the instance and the role. Nothing was stored.',
  },
  credential_mismatch: {
    kind: 'error',
    text: 'That key works, but as the other role (operator or seller). Choose the matching role. Nothing was stored.',
  },
  token_limit: {
    kind: 'error',
    text: 'You already have 10 live device tokens. Revoke one you no longer use under My devices, then try again.',
  },
  key_needed: {
    kind: 'error',
    text: 'This workspace uses your own key. Store it under My keys first.',
  },
  key_refused: {
    kind: 'error',
    text: 'The marketplace did not accept that key for this workspace, or it is for the other role. Nothing was stored.',
  },
  key_limit: {
    kind: 'error',
    text: 'You already hold 20 personal keys, or the workspace changed meanwhile. Nothing was stored.',
  },
  // Approvals of opt-in writes (ADR-0024).
  approval_approved: {
    kind: 'success',
    text: 'Approved. The AI client can now send that one change; tell it to go ahead.',
  },
  approval_declined: { kind: 'success', text: 'Declined. Nothing was sent to the marketplace.' },
  approval_unticked: {
    kind: 'error',
    text: 'Tick every confirmation box to approve. Nothing changed.',
  },
  approval_limit: {
    kind: 'error',
    text: 'The daily allowance of approved writes is used up. Nothing was approved; try again tomorrow or ask an owner to raise the limit.',
  },
  approval_writes_off: {
    kind: 'error',
    text: 'Writes are now off for this workspace, grant or device, so this change cannot be approved. Nothing changed.',
  },
  approval_gone: {
    kind: 'error',
    text: 'That change can no longer be approved: it was already decided, used or has expired. Nothing changed.',
  },
} as const satisfies Readonly<Record<string, FlashMessage>>;

export type FlashCode = keyof typeof FLASH_MESSAGES;

const isFlashCode = (code: string): code is FlashCode => Object.hasOwn(FLASH_MESSAGES, code);

/**
 * The `Location` for a redirect after a POST: `path` (a same-origin path, optionally with its own query) plus the flash
 * code. Throws for anything that is not a local path.
 */
export function flashLocation(path: string, code: FlashCode): string {
  const local = localHref(path);
  const q = local.indexOf('?');
  const base = q === -1 ? local : local.slice(0, q);
  const params = new URLSearchParams(q === -1 ? '' : local.slice(q + 1));
  params.set(FLASH_PARAM, code);
  return `${base}?${params.toString()}`;
}

/** The message for the `flash` query value of a GET, or null for none or an unknown code. */
export function flashFromQuery(value: string | null | undefined): FlashMessage | null {
  if (value === null || value === undefined || !isFlashCode(value)) return null;
  return FLASH_MESSAGES[value];
}
