// SPDX-License-Identifier: Apache-2.0
// Import tracking: the files sellers and operators send (products, offers, and the operator's hierarchies, attributes
// and value lists) are processed asynchronously, and their outcome is only visible through status calls and error
// reports. These tools read them; they never send or cancel anything.
import { z } from 'zod';
import { ErrorCode, isMbError, MbError } from '../../errors.ts';
import { callMirakl } from '../../mirakl/client.ts';
import type { Role } from '../../mirakl/connection.ts';
import { arr, bool, num, obj, scalarRows, str } from '../../mirakl/normalize.ts';
import {
  ATTRIBUTE_IMPORT,
  ATTRIBUTE_IMPORT_ERRORS,
  HIERARCHY_IMPORT,
  HIERARCHY_IMPORT_ERRORS,
  OFFER_IMPORT,
  OFFER_IMPORT_ERRORS,
  OFFER_IMPORTS,
  type Operation,
  PRICE_IMPORT_ERRORS,
  PRICE_IMPORTS,
  PRODUCT_IMPORT,
  PRODUCT_IMPORT_ERRORS,
  PRODUCT_IMPORT_TRANSFORMATION_ERRORS,
  PRODUCT_IMPORTS,
  STOCK_IMPORT,
  STOCK_IMPORT_ERRORS,
  VALUE_LIST_IMPORT,
  VALUE_LIST_IMPORT_ERRORS,
} from '../../mirakl/operations.ts';
import { linkParts } from '../../output/links.ts';
import { shapeResult } from '../../output/result.ts';
import { cleanText } from '../../output/text.ts';
import { bindingHash, decodeCursor, encodeCursor } from '../../paging.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  assertShopGranted,
  connectionArg,
  cursorArg,
  dateTimeArg,
  formatArg,
  grantedRowsNote,
  IMPORT_ID_RE,
  importIdArg,
  keepGrantedRows,
  narrowSingleShop,
  operatorOnly,
  requirePriceImportShop,
  resolveConnection,
  shopIdArg,
  shopNameArg,
  where,
} from '../common.ts';
import { getImportStatusOutput, listProductImportsOutput } from '../output-schemas.ts';
import { resolveShopFilter, SHOP_RESOLVE_COST } from '../shops/resolve-shop.ts';

/** Lines of an error report shown; the rest is counted, not shown. */
export const ERROR_REPORT_MAX_LINES = 50;

const LIST_KINDS = ['products', 'offers', 'prices'] as const;
type ListKind = (typeof LIST_KINDS)[number];

const LIST_COLUMNS = [
  'import_id',
  'shop_id',
  'status',
  'created',
  'lines_read',
  'lines_ok',
  'lines_in_error',
  'has_error_report',
  'reason',
] as const;

/** One row shape for every kind: what a kind does not report stays empty. */
function importRow(kind: ListKind, t: unknown): Record<string, unknown> {
  const r = obj(t);
  if (kind === 'products')
    return {
      import_id: num(r['import_id']),
      shop_id: num(r['shop_id']),
      status: str(r['import_status']),
      created: str(r['date_created']),
      lines_read: num(r['transform_lines_read']),
      lines_in_error: num(r['transform_lines_in_error']),
      lines_with_warning: num(r['transform_lines_with_warning']),
      has_error_report: bool(r['has_error_report']),
      has_transformation_error_report: bool(r['has_transformation_error_report']),
      reason: str(r['reason_status']),
    };
  const ok = num(r['lines_in_success']);
  const bad = num(r['lines_in_error']);
  return {
    import_id: kind === 'prices' ? (str(r['import_id']) ?? num(r['import_id'])) : num(r['import_id']),
    shop_id: num(r['shop_id']),
    status: str(r['status']),
    created: str(r['date_created']),
    // Price imports do not report lines read: ok plus rejected is the same number.
    lines_read: num(r['lines_read']) ?? (ok !== undefined && bad !== undefined ? ok + bad : undefined),
    lines_ok: ok,
    lines_in_error: bad,
    has_error_report: bool(r['has_error_report']),
    reason: str(r['reason_status']),
  };
}

/** Offer, price and stock endpoints are documented for sellers; an operator credential may be refused (to-verify). */
const isRefusal = (e: unknown): boolean =>
  isMbError(e) && (e.code === ErrorCode.NotFound || e.code === ErrorCode.UpstreamForbidden);

export const listProductImports: ToolDefinition = defineTool({
  name: 'list_product_imports',
  title: 'List product, offer and price imports',
  description:
    'List recent file imports and their progress: product (catalog) imports by default, or offer or price imports; stock imports have no list. Shows progress (waiting, running, complete, failed), rows read and rejected; filter by date or status, and, with an operator credential, by shop (id or name). Use it to spot failed imports. Details and rejection lines of one: get_import_status. Paged: pass nextCursor back as cursor. Offers and prices only; products come in one list.',
  kind: 'read',
  group: 'imports',
  shopScope: 'filter',
  roles: ['operator', 'seller'],
  cost: 1 + SHOP_RESOLVE_COST,
  inputSchema: z.object({
    connection: connectionArg,
    kind: z
      .enum(LIST_KINDS)
      .default('products')
      .describe('Which imports: products (default), offers or prices. Stock imports: get_import_status.'),
    status: z
      .string()
      .regex(/^[A-Z_]{3,40}$/, 'a status code in capitals, e.g. FAILED')
      .optional()
      .describe('Only imports in this status, e.g. FAILED or COMPLETE.'),
    shop_id: shopIdArg.describe(
      'Only imports of this shop id, e.g. 2001. Operator only; kind prices needs it (or shop_name).',
    ),
    shop_name: shopNameArg,
    updated_from: dateTimeArg('Imports changed on or after'),
    cursor: cursorArg,
    format: formatArg,
  }),
  outputSchema: listProductImportsOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    operatorOnly(conn, args, ['shop_id', 'shop_name']);
    // Refused before anything is read (no shop name lookup, no import list request).
    if (args.kind === 'products' && args.cursor !== undefined)
      throw new MbError(
        ErrorCode.CursorInvalid,
        'Product imports are not paged: there is no cursor to use.',
        {
          hint: 'Leave cursor out; use kind offers or prices for paged lists.',
        },
      );
    const shops = await resolveShopFilter(ctx, conn, args, args, args.format, 'one');
    if (shops.kind === 'ambiguous') return shops.output;
    const shopId = shops.ids?.[0];
    const kind: ListKind = args.kind;
    if (kind === 'prices')
      requirePriceImportShop(conn, shopId, 'Pass shop_id or shop_name; list_shops finds them.');
    const label = kind === 'products' ? 'product' : kind === 'offers' ? 'offer' : 'price';
    const notes: string[] = [...shops.notes];
    let rows: Array<Record<string, unknown>> = [];
    let total: number | undefined;
    let nextCursor: string | undefined;
    // Where a cursor goes on inside this page, when not all of its rows can be shown.
    let cursorAfter: ((shown: number) => string) | undefined;
    if (kind === 'products') {
      const { data } = await callMirakl(ctx, conn, PRODUCT_IMPORTS, {
        query: { status: args.status, shop_id: shopId, last_request_date: args.updated_from },
      });
      const body = obj(data);
      rows = arr(body['product_import_trackings']).map((t) => importRow(kind, t));
      total = num(body['total_count']);
    } else {
      const { cursor, format: _f, ...question } = args;
      const binding = bindingHash({ tool: 'list_product_imports', connection: conn.name, ...question });
      const page = cursor === undefined ? undefined : decodeCursor(cursor, binding);
      const pageToken = typeof page?.page === 'string' ? page.page : undefined;
      const skip = page?.skip ?? 0;
      try {
        const { data } = await callMirakl(ctx, conn, kind === 'offers' ? OFFER_IMPORTS : PRICE_IMPORTS, {
          query: {
            status: args.status,
            shop_id: shopId,
            start_date: args.updated_from,
            page_token: pageToken,
          },
        });
        const body = obj(data);
        const all = arr(body['data'])
          .map((t) => importRow(kind, t))
          .slice(skip);
        rows = all;
        cursorAfter = (shown) =>
          encodeCursor(
            pageToken,
            Math.max(1, all.length),
            binding,
            skip + all.indexOf(rows[shown - 1] as (typeof all)[number]) + 1,
          );
        const token = str(body['next_page_token']);
        if (token !== undefined && token.length <= 512 && /^[\x21-\x7e]+$/.test(token))
          nextCursor = encodeCursor(token, Math.max(1, rows.length), binding);
      } catch (error) {
        if (!(conn.role === 'operator' && isRefusal(error))) throw error;
        notes.push(
          `Mirakl did not answer the ${label} import list for this operator credential (${(error as MbError).code}); the API is documented for sellers. Try a seller connection, or read one import with get_import_status.`,
        );
      }
    }
    // Defence in depth for a shop allowlist: imports whose shop is missing or not granted are dropped (fail closed).
    const granted = keepGrantedRows(conn, rows, (r) => num(r['shop_id']));
    if (granted.dropped > 0) {
      rows = granted.rows;
      notes.push(grantedRowsNote(granted.dropped));
    }
    if (kind === 'products' && args.updated_from === undefined && args.status === undefined)
      notes.push(
        'Without updated_from or status this lists every import Mirakl keeps; filter to keep the answer small.',
      );
    return shapeResult(ctx, {
      summary: (shownOf) => {
        const n = shownOf(rows);
        const failed = rows
          .slice(0, n)
          .filter((r) => r['status'] === 'FAILED' || r['status'] === 'TRANSFORMATION_FAILED').length;
        return `${n}${total === undefined || total === n ? '' : ` of ${total}`} ${label} import(s), ${failed} failed, on ${where(conn)}${nextCursor === undefined && n === rows.length ? '' : '; more pages exist'}.`;
      },
      notes,
      format: args.format,
      ...(cursorAfter === undefined
        ? {}
        : { resume: { rows, at: (shown: number) => ({ nextCursor: cursorAfter(shown) }) } }),
      blocks: [{ source: `${label} imports`, rows, columns: LIST_COLUMNS }],
      structured: {
        connection: conn.name,
        kind,
        items: rows,
        ...(total === undefined ? {} : { totalCount: total }),
        ...(nextCursor === undefined ? {} : { nextCursor }),
      },
      meta: { rows: rows.length },
    });
  },
});

export interface ImportKind {
  readonly status: Operation;
  readonly errors: Operation;
  /** The source-file report, for kinds whose status has `has_transformation_error_report` (products). */
  readonly transformationErrors?: Operation;
  readonly roles: readonly Role[];
  /** Ids are text (prices, stocks) rather than numbers. */
  readonly textIds?: boolean;
  /** No status endpoint of its own: the status is the row of the list filtered by id (prices). */
  readonly statusFromList?: boolean;
  /** Documented for sellers only; an operator credential may be refused. */
  readonly sellerDocumented?: boolean;
}

const IMPORT_KINDS = {
  products: {
    status: PRODUCT_IMPORT,
    errors: PRODUCT_IMPORT_ERRORS,
    transformationErrors: PRODUCT_IMPORT_TRANSFORMATION_ERRORS,
    roles: ['operator', 'seller'],
  },
  offers: {
    status: OFFER_IMPORT,
    errors: OFFER_IMPORT_ERRORS,
    roles: ['operator', 'seller'],
    sellerDocumented: true,
  },
  prices: {
    status: PRICE_IMPORTS,
    errors: PRICE_IMPORT_ERRORS,
    roles: ['operator', 'seller'],
    textIds: true,
    statusFromList: true,
    sellerDocumented: true,
  },
  stocks: {
    status: STOCK_IMPORT,
    errors: STOCK_IMPORT_ERRORS,
    roles: ['operator', 'seller'],
    textIds: true,
    sellerDocumented: true,
  },
  hierarchies: { status: HIERARCHY_IMPORT, errors: HIERARCHY_IMPORT_ERRORS, roles: ['operator'] },
  attributes: { status: ATTRIBUTE_IMPORT, errors: ATTRIBUTE_IMPORT_ERRORS, roles: ['operator'] },
  value_lists: { status: VALUE_LIST_IMPORT, errors: VALUE_LIST_IMPORT_ERRORS, roles: ['operator'] },
} as const satisfies Record<string, ImportKind>;

/** The import kinds, for the reference resources. */
export const IMPORT_KIND_TABLE: Readonly<Record<string, ImportKind>> = IMPORT_KINDS;

type ImportKindName = keyof typeof IMPORT_KINDS;
const IMPORT_KIND_NAMES = Object.keys(IMPORT_KINDS) as [ImportKindName, ...ImportKindName[]];

const TEXT_TYPES = /^(?:text\/|application\/(?:xml|json|csv)$)/;

/** The first lines of a text report, cleaned; binary reports (spreadsheets) are not shown. */
export function reportExcerpt(
  text: string,
  contentType: string | undefined,
): { text: string; lines: number; shown: number } | undefined {
  if (contentType !== undefined && contentType !== '' && !TEXT_TYPES.test(contentType)) return undefined;
  // A spreadsheet sent as octet-stream starts with a zip header.
  if (text.startsWith('PK')) return undefined;
  const all = cleanText(text)
    .split('\n')
    .filter((l) => l.trim() !== '');
  const shown = all.slice(0, ERROR_REPORT_MAX_LINES);
  return { text: shown.join('\n'), lines: all.length, shown: shown.length };
}

export const getImportStatus: ToolDefinition = defineTool({
  name: 'get_import_status',
  title: 'Get an import status and errors',
  description:
    'Get the status of one import by kind and import id: products, offers, prices or stocks (seller files), or the operator imports of hierarchies, attributes and value_lists. Returns status, reason and line counts, and the first lines of the error report when one exists. Use it when an import failed or lines were rejected. Use list_product_imports to find import ids (not for stocks: the id comes from the upload). Not paged.',
  kind: 'read',
  group: 'imports',
  shopScope: 'check',
  roles: ['operator', 'seller'],
  cost: 2,
  inputSchema: z.object({
    connection: connectionArg,
    kind: z.enum(IMPORT_KIND_NAMES).describe('What was imported.'),
    import_id: importIdArg,
    shop_id: shopIdArg.describe(
      'Shop that sent the file, e.g. 2001. Only for kind prices, where an operator needs it.',
    ),
    include_error_report: z
      .boolean()
      .default(true)
      .describe('Also read the error report when the status says there is one.'),
  }),
  outputSchema: getImportStatusOutput,
  async handler(args, ctx) {
    const kind: ImportKind = IMPORT_KINDS[args.kind];
    const conn = resolveConnection(ctx, args, kind.roles);
    operatorOnly(conn, args, ['shop_id']);
    // Ids: text for prices and stocks, numbers for the rest. A number is a valid text id; a text id for a numeric
    // kind is refused unless it is all digits.
    let importId: string | number = args.import_id;
    if (kind.textIds === true) importId = String(importId);
    else if (typeof importId === 'string') {
      if (!/^[0-9]{1,15}$/.test(importId))
        throw new MbError(
          ErrorCode.InputInvalid,
          `${args.kind.replace('_', ' ')} imports have numeric ids; "${importId.slice(0, 20)}" is not a number.`,
          {
            hint: 'Use the number returned when the file was sent. Prices and stocks have ids like pri-7002.',
          },
        );
      importId = Number(importId);
    }
    if (typeof importId === 'string' && !IMPORT_ID_RE.test(importId))
      throw new MbError(ErrorCode.InputInvalid, 'The import id is not valid.');
    if (args.shop_id !== undefined && args.kind !== 'prices')
      throw new MbError(ErrorCode.InputInvalid, 'shop_id only applies to kind prices.', {
        hint: 'Leave shop_id out: the import id is enough for this kind.',
      });
    const priceShop = args.kind === 'prices' ? narrowSingleShop(conn, args.shop_id) : undefined;
    if (args.kind === 'prices')
      requirePriceImportShop(conn, priceShop, 'Pass shop_id, the shop that sent the file.');
    let status: Record<string, unknown>;
    try {
      if (kind.statusFromList === true) {
        const { data } = await callMirakl(ctx, conn, kind.status, {
          query: { import_id: [String(importId)], shop_id: priceShop },
        });
        // The list is filtered by id; trust the row only when it carries the id asked for.
        const first = arr(obj(data)['data'])
          .map(obj)
          .find((r) => String(r['import_id']) === String(importId));
        if (first === undefined)
          throw new MbError(ErrorCode.NotFound, `No ${args.kind} import has this id for this connection.`, {
            hint: 'Check the import id, and that the connection is the shop that sent the file.',
          });
        status = obj(first);
      } else {
        const { data } = await callMirakl(ctx, conn, kind.status, { path: { import: importId } });
        status = obj(data);
      }
    } catch (error) {
      // With a shop allowlist a missing import is worded like an import of another shop (P2-12). The "no answer" note
      // below would tell a missing id from one that exists for another shop.
      if (
        isMbError(error) &&
        (error.code === ErrorCode.NotFound ||
          (kind.sellerDocumented === true && conn.role === 'operator' && isRefusal(error))) &&
        kind.roles.includes('seller')
      )
        assertShopGranted(conn, undefined, 'import');
      if (!(kind.sellerDocumented === true && conn.role === 'operator' && isRefusal(error))) throw error;
      return shapeResult(ctx, {
        summary: `${args.kind} import ${importId} on ${where(conn)}: no answer from Mirakl.`,
        notes: [
          `Mirakl answered ${(error as MbError).code} for this ${args.kind} import. Either the id is wrong, or the API is documented for sellers only and this operator credential cannot read it: try the shop's own seller connection.`,
        ],
        structured: { connection: conn.name, kind: args.kind, importId, fields: [], errorReport: 'not read' },
      });
    }
    // Shop allowlist: an import of another shop, or one without a shop, is "not found" and nothing of it is returned.
    // The operator imports of hierarchies, attributes and value lists belong to no shop.
    if (kind.roles.includes('seller')) assertShopGranted(conn, num(status['shop_id']), 'import');
    const fields = scalarRows(status);
    const state = str(status['import_status']) ?? str(status['status']);
    // Two product reports exist: lines that could not be integrated (P44) and a source file that could not be read
    // (P47). Read the first that the status says exists; one report at most, so the declared cost holds.
    const hasErrorReport = bool(status['has_error_report']);
    const hasTransformationReport = bool(status['has_transformation_error_report']);
    const reportOp: Operation | undefined =
      hasErrorReport === true
        ? kind.errors
        : hasTransformationReport === true && 'transformationErrors' in kind
          ? kind.transformationErrors
          : undefined;
    const hasReport: boolean | undefined =
      reportOp !== undefined
        ? true
        : hasErrorReport === false || hasTransformationReport === false
          ? false
          : undefined;
    const notes: string[] = [];
    let report: ReturnType<typeof reportExcerpt>;
    let reportRead = false;
    if (args.include_error_report && reportOp !== undefined) {
      try {
        const r = await callMirakl<string>(ctx, conn, reportOp, { path: { import: importId } });
        reportRead = true;
        report = reportExcerpt(r.data, r.contentType);
        if (report === undefined)
          notes.push(
            'The error report is a binary file (a spreadsheet); download it from the Mirakl back office.',
          );
        else if (report.lines > report.shown)
          notes.push(`Error report: first ${report.shown} of ${report.lines} lines shown.`);
      } catch (error) {
        if (
          !isMbError(error) ||
          error.code === ErrorCode.BudgetExhausted ||
          error.code === ErrorCode.UpstreamAuth
        )
          throw error;
        notes.push(`The error report could not be read (${error.code}).`);
      }
    } else if (hasReport === undefined && args.include_error_report) {
      notes.push('Mirakl did not say whether an error report exists; none was requested.');
    }
    const rejected = num(status['lines_in_error']) ?? num(status['transform_lines_in_error']) ?? 0;
    if (hasReport === false && rejected > 0)
      notes.push(
        `Mirakl counts ${rejected} line(s) in error but says this import has no error report, so there was none to read.`,
      );
    // Only product and offer imports have a link kind; other kinds live elsewhere in a back office.
    const linkKind =
      args.kind === 'products' ? 'product_import' : args.kind === 'offers' ? 'offer_import' : undefined;
    const links = linkKind === undefined ? undefined : linkParts(conn, linkKind, [importId]);
    notes.push(...(links?.notes ?? []));
    return shapeResult(ctx, {
      summary: `${args.kind.replace('_', ' ')} import ${importId} on ${where(conn)}${state !== undefined && /^[A-Z_]{1,40}$/.test(state) ? `: ${state}` : ''}${hasReport ? ', with an error report' : ''}.`,
      notes,
      blocks: [
        { source: 'import status', rows: fields, columns: ['field', 'value'] },
        ...(report === undefined ? [] : [{ source: 'error report', text: report.text }]),
        ...(links?.blocks ?? []),
      ],
      structured: {
        connection: conn.name,
        kind: args.kind,
        importId,
        fields,
        errorReport:
          report === undefined
            ? reportRead
              ? 'binary'
              : 'not read'
            : { lines: report.lines, shown: report.shown },
        ...links?.structured,
      },
    });
  },
});
