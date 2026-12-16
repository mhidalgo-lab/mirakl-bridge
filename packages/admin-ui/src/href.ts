// SPDX-License-Identifier: Apache-2.0
// The one gate every `href` and `action` built from data passes through.

/**
 * Same-origin path for `href` / `action`: starts with one `/`, no backslash, printable ASCII. Anything else throws, so a
 * component can never emit `javascript:`, `//host` or another origin, whatever a caller passes.
 */
export function localHref(path: string): string {
  if (!/^\/(?![/\\])[!-~]*$/.test(path) || path.includes('\\')) {
    throw new TypeError('panel links must be same-origin paths');
  }
  return path;
}

/** Like `localHref`, but `undefined` instead of a throw (for optional values that come from a request). */
export function tryLocalHref(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  try {
    return localHref(path);
  } catch {
    return undefined;
  }
}
