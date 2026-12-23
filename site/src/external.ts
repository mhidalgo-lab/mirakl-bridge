// SPDX-License-Identifier: Apache-2.0
// Reports external links that do not answer. Never fails: other sites go down, refuse robots and limit requests.
import { readPages } from './links.ts';
import { GITHUB } from './paths.ts';

const urls = [
  ...new Set(
    readPages()
      .flatMap((p) => p.links)
      .filter(
        (l) =>
          /^https?:\/\//.test(l) &&
          !l.startsWith(`${GITHUB}/blob/main/`) &&
          !l.startsWith(`${GITHUB}/tree/main/`),
      )
      .map((l) => l.split('#')[0] as string)
      // Addresses of examples, not of real sites.
      .filter((l) => !/[<>]|localhost|127\.0\.0\.1|example\.(com|org|net)|\.example\b/.test(l)),
  ),
];
let bad = 0;
const queue = [...urls];
await Promise.all(
  Array.from({ length: 8 }, async () => {
    for (let url = queue.shift(); url !== undefined; url = queue.shift()) {
      try {
        const reply = await fetch(url, {
          signal: AbortSignal.timeout(10_000),
          headers: { 'user-agent': 'link-check' },
        });
        await reply.body?.cancel();
        if (!reply.ok) {
          bad++;
          console.log(`${reply.status} ${url}`);
        }
      } catch (error) {
        bad++;
        console.log(`no answer: ${url} (${(error as Error).name})`);
      }
    }
  }),
);
console.log(`external links: ${urls.length} checked, ${bad} did not answer with success`);
