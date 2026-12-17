// SPDX-License-Identifier: Apache-2.0
// HTTP-layer errors: JSON in our own words, never an upstream string, a stored value or a request value (P2-06).
import { HttpCode } from './codes.ts';

export interface HttpErrorOptions {
  readonly hint?: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** Extra machine-readable fields of ours (limit name, retry time). */
  readonly fields?: Readonly<Record<string, string | number>>;
}

/** `{"error":{"code":"MB_…","message":"…","hint":"…"}}` */
export function errorResponse(
  status: number,
  code: string,
  message: string,
  options: HttpErrorOptions = {},
): Response {
  return new Response(
    JSON.stringify({
      error: {
        code,
        message,
        ...(options.hint === undefined ? {} : { hint: options.hint }),
        ...(options.fields ?? {}),
      },
    }),
    { status, headers: { 'content-type': 'application/json; charset=utf-8', ...(options.headers ?? {}) } },
  );
}

/**
 * The one response of every authentication refusal, whatever the reason (ADR-0018). Constant on purpose. `challenge`
 * replaces the plain `Bearer` challenge (the MCP endpoints, while OAuth is served: ADR-0023); it must depend only on
 * the request's shape, never on why the credential failed.
 */
export function unauthorized(challenge = 'Bearer'): Response {
  return errorResponse(401, HttpCode.Unauthenticated, 'Authentication failed.', {
    hint: 'Send a device token for this workspace as "Authorization: Bearer mbd_…". Workspaces in pass-through mode also need your own Mirakl key in "X-Mirakl-Authorization".',
    headers: { 'www-authenticate': challenge },
  });
}

export const retryAfterSeconds = (resetAt: number, now: number): number =>
  Math.max(1, Math.ceil((resetAt - now) / 1000));
