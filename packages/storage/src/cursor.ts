// SPDX-License-Identifier: Apache-2.0
// Opaque keyset cursors: base64url of a JSON array `[tag, ...sortKey]`. The tag ties a cursor to the list it came from.

import { type PageRequest, StorageError } from './types.ts';

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 100;

export function encodeCursor(tag: string, key: readonly (string | number)[]): string {
  const bytes = new TextEncoder().encode(JSON.stringify([tag, ...key]));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** `shape` is one char per key part: `n` number, `s` string. Throws `invalid` for anything else. */
export function decodeCursor(tag: string, cursor: string, shape: string): (string | number)[] {
  const bad = (): never => {
    throw new StorageError('invalid', 'cursor is not valid');
  };
  if (cursor.length === 0 || cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) return bad();
  let parsed: unknown;
  try {
    const b64 = cursor.replaceAll('-', '+').replaceAll('_', '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return bad();
  }
  if (!Array.isArray(parsed) || parsed.length !== shape.length + 1 || parsed[0] !== tag) return bad();
  const key: (string | number)[] = [];
  for (let i = 0; i < shape.length; i++) {
    const v: unknown = parsed[i + 1];
    if (shape[i] === 'n' && typeof v === 'number' && Number.isSafeInteger(v)) key.push(v);
    else if (shape[i] === 's' && typeof v === 'string' && v.length <= 128) key.push(v);
    else return bad();
  }
  return key;
}

export function pageLimit(page: PageRequest | undefined): number {
  const limit = page?.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new StorageError('invalid', `limit must be an integer from 1 to ${MAX_LIMIT}`);
  }
  return limit;
}
