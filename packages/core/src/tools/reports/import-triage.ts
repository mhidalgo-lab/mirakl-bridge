// SPDX-License-Identifier: Apache-2.0
// Composite report: which recent imports failed or were partly rejected, why (error lines grouped by reason), and what
// to do about each group. The error report lines are upstream text: they appear only inside the enveloped blocks.
// The next step is picked by category in our own words; the category is a code we assign, not text we copy.
import { z } from 'zod';
import { ErrorCode, MbError } from '../../errors.ts';
import { type CallResult, callMirakl } from '../../mirakl/client.ts';
import { arr, bool, num, obj, str } from '../../mirakl/normalize.ts';
import {
  OFFER_IMPORT_ERRORS,
  OFFER_IMPORTS,
  PRICE_IMPORT_ERRORS,
  PRICE_IMPORTS,
  PRODUCT_IMPORT_ERRORS,
  PRODUCT_IMPORT_TRANSFORMATION_ERRORS,
  PRODUCT_IMPORTS,
} from '../../mirakl/operations.ts';
import { type Read, readAhead } from '../../mirakl/read-ahead.ts';
import { shapeResult } from '../../output/result.ts';
import { cleanText } from '../../output/text.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  connectionArg,
  dateTimeArg,
  formatArg,
  grantedRowsNote,
  IMPORT_ID_RE,
  keepGrantedRows,
  limitArg,
  narrowSingleShop,
  operatorOnly,
  requirePriceImportShop,
  resolveConnection,
  shopIdArg,
  where,
} from '../common.ts';
import { reportImportTriageOutput } from '../output-schemas.ts';
import {
  COVERAGE_COLUMNS,
  type CoverageRow,
  coverageGapNote,
  degradedOutcome,
  nothingRead,
  readPart,
} from './read-part.ts';

const DAY_MS = 86_400_000;
export const DEFAULT_WINDOW_DAYS = 7;
export const MAX_WINDOW_DAYS = 30;
/** Error-report lines grouped per import; the rest of a long report is not read. */
const MAX_LINES_PER_REPORT = 500;
/**
 * Upstream text is bounded before any pattern runs on it (a report line can be megabytes): one line is cut to this many
 * characters before it is split, and a message to the second bound before it is masked or categorised.
 */
const MAX_LINE_CHARS = 2000;
const MAX_MESSAGE_CHARS = 300;
const KINDS = ['products', 'offers', 'prices'] as const;
type Kind = (typeof KINDS)[number];
const FAILED = new Set(['FAILED', 'TRANSFORMATION_FAILED']);

interface Candidate {
  readonly kind: Kind;
  readonly id: string | number;
  readonly shop_id: number | undefined;
  readonly status: string;
  readonly created: string;
  readonly lines_in_error: number | undefined;
  readonly report: 'errors' | 'transformation' | undefined;
}

interface Category {
  readonly code: string;
  readonly test: RegExp;
  readonly who: string;
  readonly step: string;
}

/** First match wins. Steps are our words and name only tools this server has. */
const CATEGORIES: readonly Category[] = [
  {
    code: 'VALUE_NOT_ALLOWED',
    test: /not in the list|not allowed|invalid value|unknown value|allowed values|value list/i,
    who: 'SHOP,OPERATOR',
    step: 'Check the allowed values with list_value_lists and list_product_attributes; the shop corrects the value, or the operator adds it to the list if it should exist.',
  },
  {
    code: 'FILE_STRUCTURE',
    test: /header|column|delimiter|encoding|separator|cannot be read|unreadable|format of the file/i,
    who: 'SHOP',
    step: 'The file itself is malformed: compare its header with the attributes of the category (list_product_attributes) and send the file again.',
  },
  {
    code: 'MISSING_VALUE',
    test: /required|missing|mandatory|empty|blank/i,
    who: 'SHOP',
    step: 'A required value is empty: check which attributes the category requires with list_product_attributes and fill them in the file.',
  },
  {
    code: 'UNKNOWN_PRODUCT',
    test: /does not exist|not found|unknown (?:product|sku)|no product/i,
    who: 'SHOP,OPERATOR',
    step: 'The product is not in the catalog: check the product sku with get_product_offers; the product import must succeed before its offers can.',
  },
  {
    code: 'INVALID_NUMBER',
    test: /greater than|less than|negative|zero|price|quantity|number|decimal|min|max/i,
    who: 'SHOP',
    step: 'A number is out of range or badly formatted: the shop fixes price, quantity or decimal separators in the file.',
  },
];
const OTHER: Omit<Category, 'test'> & { test: RegExp } = {
  code: 'OTHER',
  test: /./,
  who: 'SHOP',
  step: 'Read the full lines of one affected import with get_import_status and fix the file accordingly.',
};

/** Token characters of an identifier-like word: letters, digits and _ . : / - (linear scan; no backtracking). */
function isTokenChar(c: number): boolean {
  return (
    (c >= 48 && c <= 57) ||
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    c === 95 ||
    c === 46 ||
    c === 58 ||
    c === 47 ||
    c === 45
  );
}

/** Replaces every token that contains a digit with `<n>`, in one pass. */
function maskDigitTokens(text: string): string {
  let out = '';
  let start = -1;
  let digit = false;
  for (let i = 0; i <= text.length; i++) {
    const c = i < text.length ? text.charCodeAt(i) : -1;
    if (c >= 0 && isTokenChar(c)) {
      if (start < 0) {
        start = i;
        digit = false;
      }
      if (c >= 48 && c <= 57) digit = true;
      continue;
    }
    if (start >= 0) {
      out += digit ? '<n>' : text.slice(start, i);
      start = -1;
    }
    if (c >= 0) out += text[i];
  }
  return out;
}

/** Digits, long ids and quoted values are masked so lines that differ only by them fall in one group. */
export function normaliseReason(message: string): string {
  return maskDigitTokens(message.slice(0, MAX_MESSAGE_CHARS).replace(/(["'`])[^"'`]{1,100}\1/g, '<x>'))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

export function categorise(message: string): Category {
  const text = message.slice(0, MAX_MESSAGE_CHARS);
  return CATEGORIES.find((c) => c.test.test(text)) ?? OTHER;
}

/** Splits one delimited line (`;` or `,`) honouring double quotes. */
function splitLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

export interface ReportLine {
  /** The error code column when the report has one (a code like 1000), else undefined. */
  readonly code: string | undefined;
  readonly message: string;
}

/** The error lines of a delimited text report: the message column, and the code column when there is one. */
export function parseReport(text: string, maxLines: number = MAX_LINES_PER_REPORT): ReportLine[] {
  const lines = cleanText(text)
    .split('\n')
    .filter((l) => l.trim() !== '')
    .slice(0, maxLines + 1)
    .map((l) => l.slice(0, MAX_LINE_CHARS));
  const head = lines[0];
  if (head === undefined) return [];
  const delimiter = (head.match(/;/g)?.length ?? 0) >= (head.match(/,/g)?.length ?? 0) ? ';' : ',';
  const names = splitLine(head, delimiter).map((h) => h.trim().toLowerCase());
  const msgAt = names.findIndex((n) => /message|error|reason|description/.test(n) && !/code/.test(n));
  const codeAt = names.findIndex((n) => /code/.test(n) && /error|reason/.test(n));
  if (msgAt < 0 && codeAt < 0) return [];
  return lines.slice(1).map((l) => {
    const cells = splitLine(l, delimiter);
    const code = codeAt >= 0 ? cells[codeAt]?.trim() : undefined;
    return {
      code: code === undefined || code === '' ? undefined : code.slice(0, 40),
      message: (msgAt >= 0 ? (cells[msgAt] ?? '') : (code ?? '')).trim().slice(0, MAX_MESSAGE_CHARS),
    };
  });
}

const GROUP_COLUMNS = [
  'kind',
  'error_code',
  'reason',
  'lines',
  'imports',
  'category',
  'who_must_act',
  'next_step',
] as const;
const IMPORT_COLUMNS = [
  'kind',
  'import_id',
  'shop_id',
  'status',
  'created',
  'lines_in_error',
  'error_report',
] as const;

/** What is grouped of an error report: its first lines, one more than grouped to know whether it goes on. */
interface ReportLines {
  readonly attempts: number;
  /** Absent for a spreadsheet, which cannot be grouped. */
  readonly lines?: readonly ReportLine[];
}

function readLines({ data, contentType, attempts }: CallResult<string>): ReportLines {
  const binary =
    data.startsWith('PK') || (contentType !== undefined && /^application\/(?!csv)/.test(contentType));
  return binary ? { attempts } : { attempts, lines: parseReport(data, MAX_LINES_PER_REPORT + 1) };
}

function candidates(kind: Kind, rows: unknown[]): Candidate[] {
  return rows.flatMap((raw) => {
    const t = obj(raw);
    const status = str(t[kind === 'products' ? 'import_status' : 'status']) ?? '';
    const bad = num(t[kind === 'products' ? 'transform_lines_in_error' : 'lines_in_error']);
    const id = kind === 'prices' ? (str(t['import_id']) ?? num(t['import_id'])) : num(t['import_id']);
    if (id === undefined) return [];
    // The id comes from upstream and ends up in a URL path: only the documented id shapes are used.
    if (typeof id === 'string' && !IMPORT_ID_RE.test(id)) return [];
    if (!FAILED.has(status) && !(bad !== undefined && bad > 0)) return [];
    const errors = bool(t['has_error_report']) === true;
    const transformation = bool(t['has_transformation_error_report']) === true;
    return [
      {
        kind,
        id,
        shop_id: num(t['shop_id']),
        status,
        created: str(t['date_created']) ?? '',
        lines_in_error: bad,
        report: errors ? 'errors' : transformation ? 'transformation' : undefined,
      } satisfies Candidate,
    ];
  });
}

export const reportImportTriage: ToolDefinition = defineTool({
  name: 'report_import_triage',
  title: 'Triage failed imports',
  description:
    'Triage imports that failed or had rejected lines: products and offers (kind picks one, or prices) changed in the last 7 days (or since updated_from, 30 days at most), optionally for one shop. Reads the error reports of the newest limit imports, groups lines by reason (error code, else the masked message) and gives a next step and who must act per group. Lists what it could not read. Cold call: up to 7 Mirakl requests. For one import use get_import_status; to list imports use list_product_imports. Not paged.',
  kind: 'read',
  group: 'reports',
  shopScope: 'filter',
  roles: ['operator', 'seller'],
  cost: 7,
  reads: ['list_product_imports', 'get_import_status'],
  inputSchema: z.object({
    connection: connectionArg,
    kind: z
      .enum(KINDS)
      .optional()
      .describe('Only this kind of import. Default: products and offers; prices only when asked.'),
    shop_id: shopIdArg.describe(
      'Only this shop. Operator only: seller credentials always read their own shop. Kind prices needs it.',
    ),
    updated_from: dateTimeArg('Imports changed on or after (default 7 days ago, at most 30)'),
    limit: limitArg(5, 3).describe(
      'How many of the newest failed imports to read the error report of (1-5).',
    ),
    format: formatArg,
  }),
  outputSchema: reportImportTriageOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    operatorOnly(conn, args, ['shop_id']);
    const now = ctx.clock.now();
    const floor = now - MAX_WINDOW_DAYS * DAY_MS;
    const asked = args.updated_from === undefined ? undefined : Date.parse(args.updated_from);
    if (asked !== undefined && Number.isNaN(asked))
      throw new MbError(ErrorCode.InputInvalid, 'updated_from is not a valid date.', {
        hint: 'Use ISO 8601, e.g. 2026-01-31T00:00:00Z, or leave it out for the last 7 days.',
      });
    const clamped = asked !== undefined && asked < floor;
    const sinceMs = asked === undefined ? now - DEFAULT_WINDOW_DAYS * DAY_MS : Math.max(asked, floor);
    const since = new Date(sinceMs).toISOString();
    const kinds: readonly Kind[] = args.kind === undefined ? ['products', 'offers'] : [args.kind];
    // Shop allowlist: one shop is always named (the import APIs filter by a single shop), never an unfiltered read.
    const shopFilterId = narrowSingleShop(conn, args.shop_id);
    if (args.kind === 'prices')
      requirePriceImportShop(conn, shopFilterId, 'Pass shop_id; list_shops finds it.');
    const shop = shopFilterId === undefined ? {} : { shop_id: shopFilterId };
    const coverage: CoverageRow[] = [];
    const found: Candidate[] = [];
    let droppedRows = 0;

    for (const kind of kinds) {
      const rows = await readPart(ctx, coverage, `${kind} import list`, 'list_product_imports', async () => {
        if (kind === 'products') {
          const { data } = await callMirakl(ctx, conn, PRODUCT_IMPORTS, {
            query: { last_request_date: since, ...shop },
          });
          return { value: arr(obj(data)['product_import_trackings']) };
        }
        const { data } = await callMirakl(ctx, conn, kind === 'offers' ? OFFER_IMPORTS : PRICE_IMPORTS, {
          query: { start_date: since, ...shop },
        });
        const body = obj(data);
        return {
          value: arr(body['data']),
          partial:
            str(body['next_page_token']) === undefined
              ? undefined
              : `Only the first page of ${kind} imports was read.`,
        };
      });
      if (rows !== undefined) {
        const granted = keepGrantedRows(conn, candidates(kind, rows), (c) => c.shop_id);
        droppedRows += granted.dropped;
        found.push(...granted.rows);
      }
    }
    found.sort((a, b) => b.created.localeCompare(a.created));
    const withReport = found.filter((c) => c.report !== undefined);
    const toRead = withReport.slice(0, args.limit);

    // Error reports of the newest few, grouped by reason across imports.
    interface Group {
      kind: Kind;
      code: string | undefined;
      reason: string;
      category: Category;
      lines: number;
      imports: Set<string>;
    }
    const groups = new Map<string, Group>();
    let linesSeen = 0;
    let readReports = 0;
    let binaryReports = 0;
    let longReports = 0;
    const unreadable = new Set<Candidate>();
    const reportsPart = 'error reports of the newest imports';
    if (toRead.length > 0) {
      await readPart(ctx, coverage, reportsPart, 'get_import_status', async () => {
        let skippedForBudget = 0;
        // The reports do not depend on each other, and an import list has just been read: sent ahead, in order below.
        const reads = toRead.map((c) => () => {
          const op =
            c.report === 'transformation'
              ? PRODUCT_IMPORT_TRANSFORMATION_ERRORS
              : c.kind === 'products'
                ? PRODUCT_IMPORT_ERRORS
                : c.kind === 'offers'
                  ? OFFER_IMPORT_ERRORS
                  : PRICE_IMPORT_ERRORS;
          // Only the lines that are grouped are kept while the other reports are read, not the body (P9-03).
          return callMirakl<string>(ctx, conn, op, { path: { import: c.id } }).then(readLines);
        });
        const ahead = await readAhead(ctx, conn, reads, { proven: true });
        for (const [i, c] of toRead.entries()) {
          if (!ctx.budget.canSpend(1)) {
            skippedForBudget++;
            continue;
          }
          let r: ReportLines;
          try {
            r = await (ahead[i] as Read<ReportLines>)();
          } catch (error) {
            // One report refused (403/404), too large or out of budget must not stop the others.
            const outcome = degradedOutcome(error);
            if (outcome === undefined) throw error;
            if (outcome.status === 'skipped (budget)') skippedForBudget++;
            else unreadable.add(c);
            continue;
          }
          readReports++;
          if (r.lines === undefined) {
            binaryReports++;
            continue;
          }
          if (r.lines.length > MAX_LINES_PER_REPORT) longReports++;
          for (const line of r.lines.slice(0, MAX_LINES_PER_REPORT)) {
            const message = line.message;
            const reason = normaliseReason(message === '' ? (line.code ?? '') : message);
            if (reason === '') continue;
            linesSeen++;
            const key = `${c.kind}|${line.code ?? reason}`;
            const g = groups.get(key) ?? {
              kind: c.kind,
              code: line.code,
              reason,
              category: categorise(message === '' ? reason : message),
              lines: 0,
              imports: new Set<string>(),
            };
            g.lines++;
            g.imports.add(`${c.kind}:${c.id}`);
            groups.set(key, g);
          }
        }
        const notRead = withReport.length - toRead.length + skippedForBudget;
        if (readReports === 0 && unreadable.size > 0 && skippedForBudget === 0)
          return {
            value: undefined,
            unavailable: `None of the ${toRead.length} error report(s) asked for could be read: Mirakl refused them (403 or 404), they were too large, or Mirakl could not answer.`,
          };
        const gaps = [
          ...(unreadable.size > 0
            ? [`${unreadable.size} could not be read (refused, too large or not answered by Mirakl)`]
            : []),
          ...(notRead > 0 ? [`${notRead} not read: limit or call budget`] : []),
          ...(longReports > 0
            ? [
                `${longReports} cut at its first ${MAX_LINES_PER_REPORT} lines, so line counts are lower bounds`,
              ]
            : []),
        ];
        return {
          value: undefined,
          partial:
            gaps.length > 0
              ? `${readReports} of ${withReport.length} error reports read (${gaps.join('; ')}).`
              : undefined,
        };
      });
    }

    const groupRows = [...groups.values()]
      .sort((a, b) => b.lines - a.lines || a.reason.localeCompare(b.reason))
      .map((g) => ({
        kind: g.kind,
        error_code: g.code ?? '',
        reason: g.reason,
        lines: g.lines,
        imports: g.imports.size,
        category: g.category.code,
        who_must_act: g.category.who,
        next_step: g.category.step,
      }));
    const importRows = found.map((c) => ({
      kind: c.kind,
      import_id: c.id,
      shop_id: c.shop_id,
      status: c.status,
      created: c.created,
      lines_in_error: c.lines_in_error,
      error_report:
        c.report === undefined
          ? 'none'
          : unreadable.has(c)
            ? 'unreadable'
            : toRead.includes(c)
              ? 'read'
              : 'not read',
    }));
    const notes = [
      `Window: imports changed since ${since.slice(0, 10)}${clamped ? ` (the oldest date this report reads; ${MAX_WINDOW_DAYS} days)` : ''}.`,
      ...(found.length > withReport.length
        ? [`${found.length - withReport.length} failed import(s) have no error report to read.`]
        : []),
      ...(unreadable.size > 0
        ? [
            `${unreadable.size} error report(s) could not be read (Mirakl answered 403 or 404, or did not answer, or the report was too large); the other reports were still read.`,
          ]
        : []),
      ...(binaryReports > 0
        ? [
            `${binaryReports} error report(s) are spreadsheets and could not be grouped; download them from the Mirakl back office.`,
          ]
        : []),
      ...(coverageGapNote(coverage) === undefined ? [] : [coverageGapNote(coverage) as string]),
      ...(droppedRows > 0 ? [grantedRowsNote(droppedRows)] : []),
    ];
    return shapeResult(ctx, {
      summary: nothingRead(coverage)
        ? `Import triage on ${where(conn)}: nothing could be read (${ctx.budget.used} Mirakl requests).`
        : `Import triage on ${where(conn)}: ${found.length} failed or partly rejected import(s), ${readReports} error report(s) read, ${linesSeen} error line(s) in ${groupRows.length} group(s) (${ctx.budget.used} Mirakl requests).`,
      notes,
      format: args.format,
      blocks: [
        { source: 'error groups', rows: groupRows, columns: GROUP_COLUMNS },
        { source: 'failed imports', rows: importRows, columns: IMPORT_COLUMNS },
        { source: 'coverage', rows: coverage, columns: COVERAGE_COLUMNS, format: 'table' },
      ],
      structured: {
        connection: conn.name,
        window: { since },
        groups: groupRows,
        items: importRows,
        coverage,
      },
      meta: { rows: importRows.length },
    });
  },
});
