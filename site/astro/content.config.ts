// SPDX-License-Identifier: Apache-2.0
// The one collection: the pages src/content.ts wrote into content/docs.

import { defineCollection } from 'astro:content';
import { docsLoader } from '@astrojs/starlight/loaders';
import { docsSchema } from '@astrojs/starlight/schema';
import { z } from 'astro/zod';

const notice = z.object({
  type: z.enum(['note', 'caution']),
  title: z.string(),
  text: z.string(),
  link: z.object({ label: z.string(), href: z.string() }).optional(),
});

export const collections = {
  docs: defineCollection({
    // The file name as it is: the loader's own would lower the case of `THREAT_MODEL`, and with it its address.
    loader: docsLoader({ generateId: ({ entry }) => entry.replace(/(\/index)?\.md$/, '') }),
    schema: docsSchema({ extend: z.object({ notices: z.array(notice).default([]) }) }),
  }),
};
