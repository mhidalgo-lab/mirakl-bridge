// SPDX-License-Identifier: Apache-2.0
// Errors of the admin API: `{"error":{"code","message","hint"}}`, the same code and hint model as tools (core
// `ErrorCode`). Messages name our fields, never a value from the request, and never upstream text (AGENTS.md rule 6).
import { ErrorCode } from '@mirakl-bridge/core';
import { StorageError } from '@mirakl-bridge/storage';
import type { ZodError } from 'zod';
import { HttpCode } from '../codes.ts';

/** The admin API's codes beyond the tool codes: the shared HTTP list (codes.ts). */
export const AdminCode = {
  Unauthenticated: HttpCode.Unauthenticated,
  Forbidden: HttpCode.Forbidden,
  Conflict: HttpCode.Conflict,
  TooLarge: HttpCode.PayloadTooLarge,
  UnsupportedMedia: HttpCode.UnsupportedMediaType,
} as const;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly hint: string | undefined;
  readonly retryAfterSeconds: number | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    options: { hint?: string; retryAfterSeconds?: number } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.hint = options.hint;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

/** One generic answer for every authentication failure, so the response never tells which part failed. */
export const unauthenticated = (): ApiError =>
  new ApiError(401, AdminCode.Unauthenticated, 'Authentication failed.', {
    hint: 'Send an admin token as "Authorization: Bearer mba_...". Create one with `mirakl-bridge admin init` or ask an owner.',
  });

export const forbidden = (message: string, hint: string): ApiError =>
  new ApiError(403, AdminCode.Forbidden, message, { hint });

export const notFound = (what: string): ApiError =>
  new ApiError(404, ErrorCode.NotFound, `There is no ${what} with that id.`, {
    hint: `List ${what}s to see the ids that exist.`,
  });

export const conflict = (message: string, hint: string): ApiError =>
  new ApiError(409, AdminCode.Conflict, message, { hint });

export const invalid = (field: string, problem: string, hint?: string): ApiError =>
  new ApiError(422, ErrorCode.InputInvalid, `${field}: ${problem}`, hint === undefined ? {} : { hint });

const SAFE_NAME = /^[A-Za-z0-9_]{1,40}$/;

/** Names the field of the first problem and what kind it is. Never repeats what was sent. */
export function fromZod(error: ZodError): ApiError {
  const issue = error.issues[0];
  if (issue === undefined) return new ApiError(400, ErrorCode.InputInvalid, 'The request body is not valid.');
  if (issue.code === 'unrecognized_keys') {
    const keys = issue.keys.filter((k) => SAFE_NAME.test(k));
    const where = issue.path.length > 0 ? ` in ${issue.path.join('.')}` : '';
    const shown = keys.length > 0 ? `"${keys.slice(0, 3).join('", "')}"` : 'a field';
    return new ApiError(400, ErrorCode.InputInvalid, `Unknown field${where}: ${shown}.`, {
      hint: 'Send only the documented fields.',
    });
  }
  const field = issue.path.length > 0 ? issue.path.map(String).join('.') : 'body';
  let problem: string;
  switch (issue.code) {
    case 'invalid_type':
      problem = issue.input === undefined ? 'is required' : `must be of type ${issue.expected}`;
      break;
    case 'too_small':
      problem = `is too small or too short (minimum ${String(issue.minimum)})`;
      break;
    case 'too_big':
      problem = `is too large or too long (maximum ${String(issue.maximum)})`;
      break;
    case 'invalid_value':
      problem = `must be one of: ${issue.values.map(String).join(', ')}`;
      break;
    case 'invalid_format':
      problem = 'has the wrong format';
      break;
    case 'custom':
      // Messages of our own refinements (written in schemas.ts); they never contain input.
      problem = issue.message;
      break;
    default:
      problem = 'is not valid';
  }
  return new ApiError(400, ErrorCode.InputInvalid, `${field} ${problem}.`.replace(/\.\.$/, '.'), {
    hint: `Fix the field "${field}" and send the request again.`,
  });
}

/** Storage refusals: clashes are conflicts, a missing parent or bad cursor is an invalid input. */
export function fromStorage(error: StorageError): ApiError {
  switch (error.code) {
    case 'conflict':
      return conflict(
        `The change clashes with existing data: ${error.message}.`,
        'Check what already exists.',
      );
    case 'not-found':
      return new ApiError(404, ErrorCode.NotFound, `Not found: ${error.message}.`, {
        hint: 'Check the ids; list the resource to see what exists.',
      });
    case 'invalid':
      return new ApiError(422, ErrorCode.InputInvalid, `Not accepted: ${error.message}.`, {
        hint: 'Check the field limits of the resource.',
      });
  }
}

export const isStorageError = (e: unknown): e is StorageError => e instanceof StorageError;
