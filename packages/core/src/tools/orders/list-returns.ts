// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import {
  CUSTOMER_TEXT_HIDDEN,
  CUSTOMER_TEXT_NOTE,
  REASON_CODE_RE,
  RETURN_COLUMNS,
  returnRow,
} from '../../mirakl/order-details.ts';
import { shapeResult } from '../../output/result.ts';
import { bindingHash, decodeCursor, encodeCursor } from '../../paging.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  commercialIdArg,
  connectionArg,
  cursorArg,
  dateTimeArg,
  endOfDay,
  formatArg,
  notEnabledNote,
  refuseReversedRanges,
  refuseWhenShopScoped,
  resolveConnection,
  where,
} from '../common.ts';
import { listReturnsOutput } from '../output-schemas.ts';
import { fetchReturns } from './fetch.ts';

// Return state codes are not a closed list in the public documentation (research: documented examples only), so any
// well-formed code is accepted.
const input = z.object({
  connection: connectionArg,
  commercial_id: commercialIdArg,
  states: z
    .array(z.string().regex(REASON_CODE_RE))
    .min(1)
    .max(8)
    .optional()
    .describe('Return state codes, e.g. ["WAITING_ACCEPTANCE", "IN_PROGRESS"].'),
  created_from: dateTimeArg('Created on or after'),
  created_to: dateTimeArg('Created before (a date alone covers that whole day, UTC)'),
  updated_from: dateTimeArg('Last updated on or after'),
  updated_to: dateTimeArg('Last updated before (a date alone covers that whole day, UTC)'),
  cursor: cursorArg,
  format: formatArg,
});

export const listReturns: ToolDefinition = defineTool({
  name: 'list_returns',
  title: 'List returns',
  description:
    'List customer returns (RMA requests) across purchases: which items come back and why, with RMA, return state, reason code, order and purchase ids. Filter by purchase, return state or dates. Where the instance lacks the returns feature the answer says so instead of failing. Use get_order with include_returns for a single order. Paged: pass nextCursor back as cursor.',
  kind: 'read',
  group: 'orders',
  shopScope: 'hidden',
  roles: ['operator', 'seller'],
  cost: 1,
  inputSchema: input,
  outputSchema: listReturnsOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    refuseWhenShopScoped(conn, 'list_returns');
    refuseReversedRanges(args, ['created', 'updated']);
    const { cursor, format, ...question } = args;
    const binding = bindingHash({ tool: 'list_returns', connection: conn.name, ...question });
    // Mirakl sets the page size for returns; the cursor records a nominal one.
    const page = cursor === undefined ? { page: undefined } : decodeCursor(cursor, binding);
    const skip = 'skip' in page ? (page.skip ?? 0) : 0;
    const read = await fetchReturns(ctx, conn, {
      order_commercial_id: args.commercial_id === undefined ? undefined : [args.commercial_id],
      return_state: args.states,
      return_creation_date_from: args.created_from,
      return_creation_date_to: endOfDay(args.created_to),
      return_last_updated_from: args.updated_from,
      return_last_updated_to: endOfDay(args.updated_to),
      page_token: typeof page.page === 'string' ? page.page : undefined,
    });
    // A cursor may point inside a page: an answer that could not show all of it goes on there.
    const rows = read.returns.slice(skip).map((x) => returnRow(x, conn.customerData === true));
    const token = read.nextToken;
    const nextCursor =
      token !== undefined && token.length <= 512 && /^[\x21-\x7e]+$/.test(token)
        ? encodeCursor(token, 1, binding)
        : undefined;
    const notes: string[] = [];
    if (read.unavailable) notes.push(notEnabledNote('Returns'));
    else if (rows.length === 0 && cursor === undefined)
      notes.push('No returns match. Widen the dates or remove a state or purchase filter.');
    if (rows.some((r) => r.description === CUSTOMER_TEXT_HIDDEN)) notes.push(CUSTOMER_TEXT_NOTE);
    return shapeResult(ctx, {
      summary: (shownOf) => {
        const n = shownOf(rows);
        return read.unavailable
          ? `Returns are unavailable on ${where(conn)}.`
          : `${n} return(s) on ${where(conn)}${nextCursor === undefined && n === rows.length ? '' : '; more pages exist'}.`;
      },
      notes,
      format,
      resume: {
        rows,
        at: (shown) => ({
          nextCursor: encodeCursor(
            typeof page.page === 'string' ? page.page : undefined,
            1,
            binding,
            skip + shown,
          ),
        }),
      },
      blocks: [{ source: 'returns', rows, columns: RETURN_COLUMNS }],
      structured: {
        connection: conn.name,
        items: rows,
        available: !read.unavailable,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      },
      meta: { rows: rows.length },
    });
  },
});
