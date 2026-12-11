// SPDX-License-Identifier: Apache-2.0
// The only fetch the live suite and the instance spike get: GET to the configured instance's API, and for OAuth
// connections a POST to the configured token URL. Anything else throws before it leaves the machine, so a bug in a
// tool cannot write to a real marketplace.
import type { FetchLike } from '../packages/core/src/index.ts';

export function readonlyFetch(apiBase: string, tokenUrl?: string, inner: FetchLike = fetch): FetchLike {
  const prefix = `${apiBase.replace(/\/+$/, '')}/`;
  return async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (tokenUrl !== undefined && url === tokenUrl && method === 'POST') return inner(input, init);
    if (!url.startsWith(prefix))
      throw new Error('live: refused a request outside the configured instance API');
    if (method !== 'GET') throw new Error('live: only GET is allowed');
    return inner(input, init);
  };
}
