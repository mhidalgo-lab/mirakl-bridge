// SPDX-License-Identifier: Apache-2.0
// Error codes of the HTTP surface (MCP endpoints and admin API), beyond the tool codes of core `ErrorCode`. Part of the
// public contract (ADR-0018): only ever added, never renamed. Bodies are `{"error":{"code","message","hint"}}`.
export const HttpCode = {
  /** Every authentication refusal, whatever the reason (one generic 401). */
  Unauthenticated: 'MB_UNAUTHENTICATED',
  /** Known caller, role does not allow the action (admin API). */
  Forbidden: 'MB_FORBIDDEN',
  /** Duplicate, record in use, last owner, a cap (admin API). */
  Conflict: 'MB_CONFLICT',
  /** Request body over the server's cap. */
  PayloadTooLarge: 'MB_PAYLOAD_TOO_LARGE',
  UnsupportedMediaType: 'MB_UNSUPPORTED_MEDIA_TYPE',
  /** Host header is not the public URL's host (DNS-rebinding defence). */
  HostRefused: 'MB_HOST_REFUSED',
  /** Origin header is not the public origin. */
  OriginRefused: 'MB_ORIGIN_REFUSED',
  /** The request took longer than the server allows. */
  RequestTimeout: 'MB_REQUEST_TIMEOUT',
  /** The answer was larger than the server allows; nothing was sent. */
  ResponseTooLarge: 'MB_RESPONSE_TOO_LARGE',
  /** `X-Mirakl-Authorization` sent to a stored-credential workspace. */
  PassThroughNotAllowed: 'MB_PASS_THROUGH_NOT_ALLOWED',
  /** The workspace cannot be served now (pass-through off, instance outside policy, inconsistent grant). */
  WorkspaceUnavailable: 'MB_WORKSPACE_UNAVAILABLE',
  /** Storage could not answer a check the request needs (fail closed). */
  ServerBusy: 'MB_SERVER_BUSY',
} as const;
