// SPDX-License-Identifier: Apache-2.0
// The only fetch the live suite gets: GET to the configured test instance's API. Anything else throws before it leaves
// the machine, so a bug in a tool cannot write to a real marketplace.
import type { FetchLike } from '../packages/core/src/index.ts';

export function readonlyFetch(apiBase: string, inner: FetchLike = fetch): FetchLike {
  const prefix = `${apiBase.replace(/\/+$/, '')}/`;
  return async (input, init) => {
    const url = String(input);
    if (!url.startsWith(prefix))
      throw new Error('live: refused a request outside the configured instance API');
    if ((init?.method ?? 'GET').toUpperCase() !== 'GET') throw new Error('live: only GET is allowed');
    return inner(input, init);
  };
}
