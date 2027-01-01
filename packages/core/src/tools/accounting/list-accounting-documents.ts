// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { ErrorCode, isMbError, MbError } from '../../errors.ts';
import { callMirakl } from '../../mirakl/client.ts';
import { arr, num, obj, str } from '../../mirakl/normalize.ts';
import { ACCOUNTING_DOCUMENTS } from '../../mirakl/operations.ts';
import { shapeResult } from '../../output/result.ts';
import { bindingHash, decodeCursor, encodeCursor } from '../../paging.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  connectionArg,
  cursorArg,
  dateTimeArg,
  endOfDay,
  formatArg,
  grantedRowsNote,
  keepGrantedRows,
  limitArg,
  operatorOnly,
  refuseReversedRanges,
  resolveConnection,
  shopIdArg,
  shopNameArg,
  where,
} from '../common.ts';
import { listAccountingDocumentsOutput } from '../output-schemas.ts';
import { resolveShopFilter, SHOP_RESOLVE_COST } from '../shops/resolve-shop.ts';

/** IV01 document types. There is no "all types" value: leaving `type` out means AUTO_INVOICE (research: IV01). */
const KINDS = ['AUTO_INVOICE', 'AUTO_INVOICE_V2', 'MANUAL_INVOICE', 'MANUAL_CREDIT'] as const;

const input = z.object({
  connection: connectionArg,
  shop_id: shopIdArg.describe('Only this shop (seller) id, e.g. 2001. Operator only.'),
  shop_name: shopNameArg,
  created_from: dateTimeArg('Documents created on or after'),
  created_to: dateTimeArg('Documents created on or before (a date alone covers that whole day, UTC)'),
  kind: z
    .enum(KINDS)
    .optional()
    .describe(
      'Document type, e.g. MANUAL_CREDIT (a credit note). Default: AUTO_INVOICE, Mirakl\'s own default; there is no "every type" value, so call once per type.',
    ),
  limit: limitArg(100, 20),
  cursor: cursorArg,
  format: formatArg,
});

export const ACCOUNTING_COLUMNS: readonly string[] = [
  'document_id',
  'type',
  'state',
  'shop_id',
  'shop_name',
  'issued',
  'due',
  'currency',
  'total_excl_tax',
  'total_incl_tax',
  'payment_state',
];

/** One IV01 document as a flat row. Names and labels are upstream text: the row only reaches output in an envelope. */
export function accountingRow(d: unknown): Record<string, string | number | undefined> {
  const r = obj(d);
  const payment = obj(r['payment']);
  const issuer = obj(r['issuing_user']);
  return {
    document_id: str(r['invoice_id']) ?? str(r['id']),
    type: str(r['type']),
    state: str(r['state']),
    shop_id: num(r['shop_id']),
    shop_name: str(r['shop_name']),
    created: str(r['date_created']),
    issued: str(r['issue_date']),
    due: str(r['due_date']),
    currency: str(r['currency_iso_code']),
    total_excl_tax: num(r['total_amount_excl_taxes']),
    total_incl_tax: num(r['total_amount_incl_taxes']),
    payment_state: str(payment['state']),
    payment_date: str(payment['transaction_date']),
    // Who issued it: the kind of issuer only. The issuer's own text (a person or team name) is not copied.
    issuer_type: str(issuer['type']),
  };
}

export const listAccountingDocuments: ToolDefinition = defineTool({
  name: 'list_accounting_documents',
  title: 'List invoices and credit notes',
  description:
    'List accounting documents (invoices and credit notes) with type, state, issue and due dates, currency, totals with and without tax and payment state; filter by shop (id or name), creation period and kind. Listing only: no download or payment. Use list_shops for shop ids. Off unless the connection turns accounting on (MB_ACCOUNTING=true). Paged: pass nextCursor back as cursor.',
  kind: 'read',
  group: 'accounting',
  shopScope: 'filter',
  roles: ['operator', 'seller'],
  cost: 1 + SHOP_RESOLVE_COST,
  inputSchema: input,
  outputSchema: listAccountingDocumentsOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    if (conn.accounting !== true) {
      throw new MbError(
        ErrorCode.ToolDisabled,
        `Accounting documents are off for connection "${conn.name}".`,
        {
          hint: 'Turn accounting on for this connection: MB_ACCOUNTING=true (environment mode) or accounting: true on the connection in MB_CONFIG, then restart the server. whoami shows accounting: on|off.',
        },
      );
    }
    operatorOnly(conn, args, ['shop_id', 'shop_name']);
    refuseReversedRanges(args, ['created']);
    const shops = await resolveShopFilter(ctx, conn, args, args, args.format, 'one');
    if (shops.kind === 'ambiguous') return shops.output;
    const { cursor, format, limit, ...question } = args;
    const binding = bindingHash({ tool: 'list_accounting_documents', connection: conn.name, ...question });
    const page = cursor === undefined ? { page: 0, size: limit } : decodeCursor(cursor, binding);
    const offset = typeof page.page === 'number' ? page.page : 0;
    const { data } = await callMirakl(ctx, conn, ACCOUNTING_DOCUMENTS, {
      query: {
        shop: shops.ids?.[0],
        start_date: args.created_from,
        end_date: endOfDay(args.created_to),
        type: args.kind,
        max: page.size,
        offset,
      },
    }).catch((error: unknown) => {
      // Mirakl documents this type, but an instance may refuse it.
      if (args.kind === 'AUTO_INVOICE_V2' && isMbError(error) && error.code === ErrorCode.UpstreamRejected)
        throw new MbError(error.code, error.message, {
          ...(error.details === undefined ? {} : { details: error.details }),
          localDetails: error.localDetails,
          hint: 'This instance may not offer AUTO_INVOICE_V2 documents: try kind AUTO_INVOICE. Otherwise a filter value is not valid; see the message in details.',
        });
      throw error;
    });
    const body = obj(data);
    const read = arr(body['invoices']).map(accountingRow);
    const granted = keepGrantedRows(conn, read, (r) => num(r['shop_id']));
    const rows = granted.rows;
    const total = num(body['total_count']);
    const next = offset + read.length;
    const more = total !== undefined ? next < total : read.length === page.size;
    const nextCursor = more && read.length > 0 ? encodeCursor(next, page.size, binding) : undefined;
    return shapeResult(ctx, {
      summary: (shownOf) => {
        const n = shownOf(rows);
        // Cut: the range ends at the last row shown, as the cursor does.
        const end = n < rows.length ? offset + read.indexOf(rows[n - 1] as (typeof read)[number]) + 1 : next;
        return `${n}${total === undefined ? '' : ` of ${total}`} accounting document(s) on ${where(conn)}${read.length > 0 ? `, rows ${offset + 1}-${end}` : ''}.`;
      },
      notes: [
        ...shops.notes,
        ...(granted.dropped > 0 ? [grantedRowsNote(granted.dropped)] : []),
        ...(rows.length === 0 && cursor === undefined
          ? ['No accounting documents match these filters.']
          : []),
      ],
      format,
      resume: {
        rows,
        at: (shown) => ({
          nextCursor: encodeCursor(
            offset + read.indexOf(rows[shown - 1] as (typeof read)[number]) + 1,
            page.size,
            binding,
          ),
        }),
      },
      blocks: [{ source: 'accounting documents', rows, columns: ACCOUNTING_COLUMNS }],
      structured: {
        connection: conn.name,
        items: rows,
        ...(total === undefined ? {} : { totalCount: total }),
        ...(nextCursor === undefined ? {} : { nextCursor }),
      },
      meta: { rows: rows.length },
    });
  },
});
