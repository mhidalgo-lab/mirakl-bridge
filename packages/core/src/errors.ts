// SPDX-License-Identifier: Apache-2.0
import { type CallToolResult, ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';
import { redact } from './redact.ts';

/**
 * Stable error codes (docs/dev/tool-conventions.md, "Error codes"). They are part of the public contract: agents and
 * docs refer to them, so they are only ever added, never renamed or removed.
 */
export const ErrorCode = {
  ConfigMissing: 'MB_CONFIG_MISSING',
  ToolDisabled: 'MB_TOOL_DISABLED',
  InputInvalid: 'MB_INPUT_INVALID',
  NotFound: 'MB_NOT_FOUND',
  ConnectionUnknown: 'MB_CONNECTION_UNKNOWN',
  RoleUnsupported: 'MB_ROLE_UNSUPPORTED',
  CursorInvalid: 'MB_CURSOR_INVALID',
  LimitResponseTooLarge: 'MB_LIMIT_RESPONSE_TOO_LARGE',
  BudgetExhausted: 'MB_BUDGET_EXHAUSTED',
  UpstreamAuth: 'MB_UPSTREAM_AUTH',
  UpstreamForbidden: 'MB_UPSTREAM_FORBIDDEN',
  UpstreamRateLimited: 'MB_UPSTREAM_RATE_LIMITED',
  UpstreamTimeout: 'MB_UPSTREAM_TIMEOUT',
  UpstreamUnavailable: 'MB_UPSTREAM_UNAVAILABLE',
  UpstreamRejected: 'MB_UPSTREAM_REJECTED',
  UpstreamError: 'MB_UPSTREAM_ERROR',
  Internal: 'MB_INTERNAL',
  /** A shop outside the caller's grant (team server, ADR-0018). */
  ShopNotGranted: 'MB_SHOP_NOT_GRANTED',
  /** A limit of this server (per person, device or credential), with when to retry (ADR-0018). */
  RateLimited: 'MB_RATE_LIMITED',
  /** A write tool called where writes are off (ADR-0024). */
  WritesOff: 'MB_WRITES_OFF',
  /** No way to ask a person for approval: the client cannot elicit and there is no approval page (ADR-0024). */
  ApprovalUnavailable: 'MB_APPROVAL_UNAVAILABLE',
  /** An approval that is unknown, expired, used, declined, someone else's, or for another change (ADR-0024). */
  ApprovalInvalid: 'MB_APPROVAL_INVALID',
  /** The daily write allowance of the grant or the deployment is used up (ADR-0024). */
  WriteLimit: 'MB_WRITE_LIMIT',
  /** The write was sent but its outcome is unknown (timeout, network failure, 5xx): read the state back (ADR-0024). */
  WriteOutcomeUnknown: 'MB_WRITE_OUTCOME_UNKNOWN',
  /** A daily or monthly quota of this server on the caller's grant is used up, with when it resets (ADR-0028). */
  QuotaExceeded: 'MB_QUOTA_EXCEEDED',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Who is at fault: the caller (fix the input), upstream (Mirakl), or this server. Unknown codes count as server. */
export type FaultClass = 'caller' | 'upstream' | 'server';

const FAULT: Readonly<Record<ErrorCode, FaultClass>> = {
  MB_CONFIG_MISSING: 'caller',
  MB_TOOL_DISABLED: 'caller',
  MB_INPUT_INVALID: 'caller',
  MB_NOT_FOUND: 'caller',
  MB_CONNECTION_UNKNOWN: 'caller',
  MB_ROLE_UNSUPPORTED: 'caller',
  MB_CURSOR_INVALID: 'caller',
  MB_LIMIT_RESPONSE_TOO_LARGE: 'caller',
  MB_BUDGET_EXHAUSTED: 'caller',
  MB_UPSTREAM_AUTH: 'upstream',
  MB_UPSTREAM_FORBIDDEN: 'upstream',
  MB_UPSTREAM_RATE_LIMITED: 'upstream',
  MB_UPSTREAM_TIMEOUT: 'upstream',
  MB_UPSTREAM_UNAVAILABLE: 'upstream',
  MB_UPSTREAM_REJECTED: 'upstream',
  MB_UPSTREAM_ERROR: 'upstream',
  MB_INTERNAL: 'server',
  MB_SHOP_NOT_GRANTED: 'caller',
  MB_RATE_LIMITED: 'caller',
  MB_WRITES_OFF: 'caller',
  MB_APPROVAL_UNAVAILABLE: 'caller',
  MB_APPROVAL_INVALID: 'caller',
  MB_WRITE_LIMIT: 'caller',
  MB_WRITE_OUTCOME_UNKNOWN: 'upstream',
  MB_QUOTA_EXCEEDED: 'caller',
};

export const faultClass = (code: string): FaultClass => FAULT[code as ErrorCode] ?? 'server';

export interface MbErrorOptions {
  /** What the agent (or user) can do about it. Written by us, never upstream text. */
  hint?: string;
  /** Structured details for the agent (never secrets; redacted on output). */
  details?: Record<string, unknown>;
  /**
   * The details were produced here (limits, counts, our own setting names) and hold no upstream text: shown as they
   * are. Default false: details may carry upstream text and are shown only inside the untrusted-data envelope.
   */
  localDetails?: boolean;
  cause?: unknown;
}

/** An expected, agent-actionable failure. `message` and `hint` must be safe to show to the client. */
export class MbError extends Error {
  readonly code: ErrorCode;
  readonly hint: string | undefined;
  readonly details: Record<string, unknown> | undefined;
  readonly localDetails: boolean;
  /** Requests the upstream client had sent for the call that failed with this error; unset outside that client. */
  requestsSent?: number;

  constructor(code: ErrorCode, message: string, options: MbErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'MbError';
    this.code = code;
    this.hint = options.hint;
    this.details = options.details;
    this.localDetails = options.localDetails === true;
  }
}

export const isMbError = (e: unknown): e is MbError => e instanceof MbError;

/** `_meta` key carrying the error code on tool results, so clients can branch without parsing text. */
export const ERROR_META_KEY = 'mirakl-bridge/error';

/** Renders details that may contain upstream text inside the untrusted-data envelope. */
export type UntrustedRenderer = (text: string, source: string) => string;

export interface ToolErrorOptions {
  /** Without a renderer, non-local details are withheld rather than shown unwrapped (fail closed). */
  renderUntrusted?: UntrustedRenderer;
}

/**
 * Maps any thrown value to an MCP tool error result (`isError: true`, text `CODE: message`, optional `Hint:`). An
 * unexpected error never leaks its text: it becomes MB_INTERNAL with the request id as reference.
 */
export function toToolErrorResult(
  error: unknown,
  requestId: string,
  options: ToolErrorOptions = {},
): CallToolResult {
  const lb = isMbError(error)
    ? error
    : new MbError(ErrorCode.Internal, `Internal error. Reference: ${requestId}.`);
  const lines = [`${lb.code}: ${lb.message}`];
  if (lb.hint) lines.push(`Hint: ${lb.hint}`);
  if (lb.details && Object.keys(lb.details).length > 0) {
    const body = `Details: ${JSON.stringify(lb.details)}`;
    if (lb.localDetails) lines.push(body);
    else if (options.renderUntrusted) lines.push(options.renderUntrusted(body, 'error details'));
  }
  return {
    isError: true,
    content: [{ type: 'text', text: redact(lines.join('\n')) }],
    _meta: { [ERROR_META_KEY]: { code: lb.code, fault: faultClass(lb.code), requestId } },
  };
}

/**
 * A failed resource read or prompt as clients see it: caller faults are `-32602`, everything else `-32603`, with the
 * code in `error.data.code`. Messages are redacted; unknown errors never leak text.
 */
export function toProtocolError(error: unknown): ProtocolError {
  if (isMbError(error)) {
    const data: Record<string, unknown> = { code: error.code };
    if (error.hint) data['hint'] = redact(error.hint);
    return new ProtocolError(
      faultClass(error.code) === 'caller' ? ProtocolErrorCode.InvalidParams : ProtocolErrorCode.InternalError,
      redact(`${error.code}: ${error.message}${error.hint ? ` Hint: ${error.hint}` : ''}`),
      data,
    );
  }
  return new ProtocolError(ProtocolErrorCode.InternalError, 'Internal error while handling the request.', {
    code: ErrorCode.Internal,
  });
}
