// SPDX-License-Identifier: Apache-2.0
// Import tracking: the files sellers and operators send (products, offers, and the operator's hierarchies, attributes
// and value lists) are processed asynchronously, and their outcome is only visible through status calls and error
// reports. These tools read them; they never send or cancel anything.
import { z } from 'zod';
import { ErrorCode, isMbError } from '../../errors.ts';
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
  type Operation,
  PRODUCT_IMPORT,
  PRODUCT_IMPORT_ERRORS,
  PRODUCT_IMPORT_TRANSFORMATION_ERRORS,
  PRODUCT_IMPORTS,
  VALUE_LIST_IMPORT,
  VALUE_LIST_IMPORT_ERRORS,
} from '../../mirakl/operations.ts';
import { shapeResult } from '../../output/result.ts';
import { cleanText } from '../../output/text.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  connectionArg,
  dateTimeArg,
  formatArg,
  importIdArg,
  resolveConnection,
  shopIdArg,
  where,
} from '../common.ts';

/** Lines of an error report shown; the rest is counted, not shown. */
export const ERROR_REPORT_MAX_LINES = 50;

const PRODUCT_IMPORT_STATUSES = ['CANCELLED', 'WAITING', 'RUNNING', 'SENT', 'COMPLETE', 'FAILED'] as const;

export const listProductImports: ToolDefinition = defineTool({
  name: 'list_product_imports',
  title: 'List product imports',
  description:
    'List recent catalog (product) file imports and their progress: waiting, running, sent, complete or failed, rows read and rows rejected; filter by shop, date or progress. Use it to spot which seller catalog uploads broke this week. Details and rejection lines of one: get_import_status. Not paged.',
  kind: 'read',
  group: 'imports',
  roles: ['operator', 'seller'],
  cost: 1,
  inputSchema: z.object({
    connection: connectionArg,
    status: z.enum(PRODUCT_IMPORT_STATUSES).optional().describe('Only imports in this status, e.g. FAILED.'),
    shop_id: shopIdArg,
    updated_from: dateTimeArg('Imports changed on or after'),
    format: formatArg,
  }),
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    const { data } = await callMirakl(ctx, conn, PRODUCT_IMPORTS, {
      query: {
        status: args.status,
        shop_id: args.shop_id,
        last_request_date: args.updated_from,
      },
    });
    const body = obj(data);
    const rows = arr(body['product_import_trackings']).map((t) => {
      const r = obj(t);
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
    });
    const total = num(body['total_count']);
    const failed = rows.filter((r) => r.status === 'FAILED' || r.status === 'TRANSFORMATION_FAILED').length;
    const notes: string[] = [];
    if (args.updated_from === undefined && args.status === undefined)
      notes.push(
        'Without updated_from or status this lists every import Mirakl keeps; filter to keep the answer small.',
      );
    return shapeResult(ctx, {
      summary: `${rows.length}${total === undefined || total === rows.length ? '' : ` of ${total}`} product import(s), ${failed} failed, on ${where(conn)}.`,
      notes,
      format: args.format,
      blocks: [
        {
          source: 'product imports',
          rows,
          columns: [
            'import_id',
            'shop_id',
            'status',
            'created',
            'lines_read',
            'lines_in_error',
            'has_error_report',
            'reason',
          ],
        },
      ],
      structured: {
        connection: conn.name,
        items: rows,
        ...(total === undefined ? {} : { totalCount: total }),
      },
      meta: { rows: rows.length },
    });
  },
});

interface ImportKind {
  readonly status: Operation;
  readonly errors: Operation;
  /** The source-file report, for kinds whose status has `has_transformation_error_report` (products). */
  readonly transformationErrors?: Operation;
  readonly roles: readonly Role[];
}

const IMPORT_KINDS = {
  products: {
    status: PRODUCT_IMPORT,
    errors: PRODUCT_IMPORT_ERRORS,
    transformationErrors: PRODUCT_IMPORT_TRANSFORMATION_ERRORS,
    roles: ['operator', 'seller'],
  },
  offers: { status: OFFER_IMPORT, errors: OFFER_IMPORT_ERRORS, roles: ['operator', 'seller'] },
  hierarchies: { status: HIERARCHY_IMPORT, errors: HIERARCHY_IMPORT_ERRORS, roles: ['operator'] },
  attributes: { status: ATTRIBUTE_IMPORT, errors: ATTRIBUTE_IMPORT_ERRORS, roles: ['operator'] },
  value_lists: { status: VALUE_LIST_IMPORT, errors: VALUE_LIST_IMPORT_ERRORS, roles: ['operator'] },
} as const satisfies Record<string, ImportKind>;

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
    'Get the status of one import by kind and import id: products or offers (seller files), or the operator imports of hierarchies, attributes and value_lists. Returns status, reason and line counts, and the first lines of the error report when one exists. Use it when an import failed or lines were rejected. Use list_product_imports to find import ids. Not paged.',
  kind: 'read',
  group: 'imports',
  roles: ['operator', 'seller'],
  cost: 2,
  inputSchema: z.object({
    connection: connectionArg,
    kind: z.enum(IMPORT_KIND_NAMES).describe('What was imported.'),
    import_id: importIdArg,
    include_error_report: z
      .boolean()
      .default(true)
      .describe('Also read the error report when the status says there is one.'),
  }),
  async handler(args, ctx) {
    const kind: ImportKind = IMPORT_KINDS[args.kind];
    const conn = resolveConnection(ctx, args, kind.roles);
    const { data } = await callMirakl(ctx, conn, kind.status, { path: { import: args.import_id } });
    const status = obj(data);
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
        const r = await callMirakl<string>(ctx, conn, reportOp, { path: { import: args.import_id } });
        reportRead = true;
        report = reportExcerpt(r.data, r.contentType);
        if (report === undefined)
          notes.push(
            'The error report is a binary file (a spreadsheet); download it from the Mirakl back office.',
          );
        else if (report.lines > report.shown)
          notes.push(`Error report: first ${report.shown} of ${report.lines} lines shown.`);
      } catch (error) {
        if (!isMbError(error) || error.code === ErrorCode.BudgetExhausted) throw error;
        notes.push(`The error report could not be read (${error.code}).`);
      }
    } else if (hasReport === undefined && args.include_error_report) {
      notes.push('Mirakl did not say whether an error report exists; none was requested.');
    }
    return shapeResult(ctx, {
      summary: `${args.kind.replace('_', ' ')} import ${args.import_id} on ${where(conn)}${state !== undefined && /^[A-Z_]{1,40}$/.test(state) ? `: ${state}` : ''}${hasReport ? ', with an error report' : ''}.`,
      notes,
      blocks: [
        { source: 'import status', rows: fields, columns: ['field', 'value'] },
        ...(report === undefined ? [] : [{ source: 'error report', text: report.text }]),
      ],
      structured: {
        connection: conn.name,
        kind: args.kind,
        importId: args.import_id,
        fields,
        errorReport:
          report === undefined
            ? reportRead
              ? 'binary'
              : 'not read'
            : { lines: report.lines, shown: report.shown },
      },
    });
  },
});
