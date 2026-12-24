// SPDX-License-Identifier: Apache-2.0
// One paging contract (docs/dev/tool-conventions.md, "Paging"): `limit` and `cursor` in, `nextCursor` out, present
// only when more rows exist. The cursor is opaque base64url JSON. It carries where the next upstream page starts (an
// offset for offset-paginated APIs such as OR11 and S20, or Mirakl's page token for seek-paginated ones such as ST11),
// the page size, and a binding hash of the tool and every argument that shapes the result, so a cursor from one
// question cannot be replayed against another. The hash is not a secret: everything a cursor carries is re-validated on use.
import { ErrorCode, MbError } from './errors.ts';

interface CursorBody {
  readonly v: 1;
  /**
   * Next upstream offset (offset pagination) or the upstream page token (seek pagination). Absent: the first page
   * again, read past `k` rows.
   */
  readonly p?: number | string;
  /** Rows of that page already shown: an answer that could not show a whole page goes on inside it. */
  readonly k?: number;
  /** Page size the first call used. */
  readonly s: number;
  /** Binding hash. */
  readonly b: string;
}

const MAX_CURSOR_CHARS = 1_024;

/** 64-bit FNV-1a as hex: stable, fast, not cryptographic (the binding is a consistency check, not a secret). */
export function bindingHash(value: unknown): string {
  const text = JSON.stringify(value, (_k, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i));
    h = (h * prime) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

const toBase64Url = (text: string): string =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

const fromBase64Url = (text: string): string => {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

export function encodeCursor(
  page: number | string | undefined,
  size: number,
  binding: string,
  skip = 0,
): string {
  const body: CursorBody = {
    v: 1,
    ...(page === undefined ? {} : { p: page }),
    ...(skip > 0 ? { k: skip } : {}),
    s: size,
    b: binding,
  };
  return toBase64Url(JSON.stringify(body));
}

const invalid = (why: string) =>
  new MbError(ErrorCode.CursorInvalid, `The cursor is not valid for this call: ${why}.`, {
    hint: 'Pass back nextCursor exactly as returned, with the same arguments as the call that returned it. Or start again without a cursor.',
  });

/** Largest page size a cursor may carry: the maximum of every tool's `limit` (Mirakl's own page size limit). */
export const MAX_CURSOR_PAGE_SIZE = 100;

/**
 * Decodes and checks a cursor against the current call's binding. The page size it carries is never trusted: it is
 * clamped to `maxSize` (default: the largest `limit` any tool accepts), so a hand-made cursor cannot ask for more rows
 * than the tool's own argument allows.
 */
export function decodeCursor(
  cursor: string,
  binding: string,
  maxSize: number = MAX_CURSOR_PAGE_SIZE,
): { page: number | string | undefined; size: number; skip?: number } {
  if (cursor.length > MAX_CURSOR_CHARS || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw invalid('malformed');
  let body: unknown;
  try {
    body = JSON.parse(fromBase64Url(cursor));
  } catch {
    throw invalid('malformed');
  }
  const c = body as Partial<CursorBody>;
  if (c.v !== 1 || typeof c.b !== 'string' || typeof c.s !== 'number') throw invalid('malformed');
  if (c.b !== binding)
    throw invalid('it belongs to a different question (tool, connection or filters changed)');
  if (!Number.isInteger(c.s) || c.s < 1 || c.s > 500) throw invalid('page size out of range');
  const skip = c.k ?? 0;
  if (!Number.isInteger(skip) || skip < 0 || skip > 10_000) throw invalid('malformed');
  if (c.p === undefined && skip > 0) {
    // the first page again
  } else if (typeof c.p === 'number') {
    if (!Number.isInteger(c.p) || c.p < 1 || c.p > 1_000_000) throw invalid('offset out of range');
  } else if (typeof c.p !== 'string' || c.p.length === 0 || c.p.length > 512 || !/^[\x21-\x7e]+$/.test(c.p)) {
    throw invalid('malformed');
  }
  return { page: c.p, size: Math.min(c.s, maxSize), ...(skip > 0 ? { skip } : {}) };
}
