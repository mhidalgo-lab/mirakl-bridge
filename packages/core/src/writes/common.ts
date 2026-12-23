// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { neutralise } from '../output/envelope.ts';
import { cleanText } from '../output/text.ts';

/**
 * Whether free text a write sends is exactly what the approval can show: nothing that cleaning or neutralising would
 * take out or rewrite (control and hidden characters, a look-alike of the envelope marker). Every free-text argument
 * of a write tool is refused unless it passes.
 */
export const isShownAsSent = (text: string): boolean => neutralise(cleanText(text)) === text;

/**
 * Every write tool takes `approval_id` (ADR-0024): the id of a pending write a person approved on the panel page, sent
 * when calling the tool again after the approval. It names a pending write; it is not a secret and approves nothing
 * by itself.
 */
export const approvalIdArg: z.ZodOptional<z.ZodString> = z
  .string()
  .regex(/^[0-9a-f]{32}$/, 'an approval id is 32 lowercase hex characters')
  .optional()
  .describe(
    'Only when calling again after a person approved this change on the approval page: the approval_id the first call returned. Leave it out on the first call.',
  );

/** The sentence every write tool description starts with while writes are experimental (ADR-0024). */
export const EXPERIMENTAL_PREFIX = 'Experimental (unverified on a real Mirakl instance).';

/** The sentence every write tool description carries about approval. */
export const APPROVAL_SENTENCE =
  'Nothing is sent until a person approves this exact change: the client asks them to confirm, or the call returns an approval link; never approve on their behalf.';
