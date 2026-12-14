// SPDX-License-Identifier: Apache-2.0
// Composite report: which recent imports failed or were partly rejected, why (error lines grouped by reason), and what
// to do about each group. The error report lines are upstream text: they appear only inside the enveloped blocks.
// The next step is picked by category in our own words; the category is a code we assign, not text we copy.
import { z } from 'zod';
import { callMirakl } from '../../mirakl/client.ts';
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
import { shapeResult } from '../../output/result.ts';
import { cleanText } from '../../output/text.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import {
  connectionArg,
  dateTimeArg,
  formatArg,
  limitArg,
  resolveConnection,
  shopIdArg,
  where,
} from '../common.ts';
import { COVERAGE_COLUMNS, type CoverageRow, coverageGapNote, nothingRead, readPart } from './read-part.ts';

const DAY_MS = 86_400_000;
export const DEFAULT_WINDOW_DAYS = 7;
export const MAX_WINDOW_DAYS = 30;
/** Error-report lines grouped per import; the rest of a long report is not read. */
const MAX_LINES_PER_REPORT = 500;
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

/** Digits, long ids and quoted values are masked so lines that differ only by them fall in one group. */
export function normaliseReason(message: string): string {
  return message
    .replace(/(["'`])[^"'`]{1,100}\1/g, '<x>')
    .replace(/[A-Za-z0-9_.:/-]*[0-9][A-Za-z0-9_.:/-]*/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

export function categorise(message: string): Category {
  return CATEGORIES.find((c) => c.test.test(message)) ?? OTHER;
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
export function parseReport(text: string): ReportLine[] {
  const lines = cleanText(text)
    .split('\n')
    .filter((l) => l.trim() !== '')
    .slice(0, MAX_LINES_PER_REPORT + 1);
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
      message: (msgAt >= 0 ? (cells[msgAt] ?? '') : (code ?? '')).trim(),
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

function candidates(kind: Kind, rows: unknown[]): Candidate[] {
  return rows.flatMap((raw) => {
    const t = obj(raw);
    const status = str(t[kind === 'products' ? 'import_status' : 'status']) ?? '';
    const bad = num(t[kind === 'products' ? 'transform_lines_in_error' : 'lines_in_error']);
    const id = kind === 'prices' ? (str(t['import_id']) ?? num(t['import_id'])) : num(t['import_id']);
    if (id === undefined) return [];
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
    'Triage imports that failed or had rejected lines: products and offers (kind picks one, or prices) changed in the last 7 days (or since updated_from, 30 days at most), optionally for one shop. Reads the error reports of the newest limit imports, groups lines by reason (error code, else the masked message) and gives a next step and who must act per group. Lists what it could not read. Cold call: up to 8 Mirakl requests. For one import use get_import_status; to list imports use list_product_imports. Not paged.',
  kind: 'read',
  group: 'reports',
  roles: ['operator', 'seller'],
  cost: 8,
  reads: ['list_product_imports', 'get_import_status'],
  inputSchema: z.object({
    connection: connectionArg,
    kind: z
      .enum(KINDS)
      .optional()
      .describe('Only this kind of import. Default: products and offers; prices only when asked.'),
    shop_id: shopIdArg.describe('Only this shop. Seller credentials always read their own shop.'),
    updated_from: dateTimeArg('Imports changed on or after (default 7 days ago, at most 30)'),
    limit: limitArg(5, 3).describe(
      'How many of the newest failed imports to read the error report of (1-5).',
    ),
    format: formatArg,
  }),
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    const now = ctx.clock.now();
    const floor = now - MAX_WINDOW_DAYS * DAY_MS;
    const asked = args.updated_from === undefined ? Number.NaN : Date.parse(args.updated_from);
    const clamped = !Number.isNaN(asked) && asked < floor;
    const sinceMs = Number.isNaN(asked) ? now - DEFAULT_WINDOW_DAYS * DAY_MS : Math.max(asked, floor);
    const since = new Date(sinceMs).toISOString();
    const kinds: readonly Kind[] = args.kind === undefined ? ['products', 'offers'] : [args.kind];
    const shop = args.shop_id === undefined ? {} : { shop_id: args.shop_id };
    const coverage: CoverageRow[] = [];
    const found: Candidate[] = [];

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
      if (rows !== undefined) found.push(...candidates(kind, rows));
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
    const reportsPart = 'error reports of the newest imports';
    if (toRead.length > 0) {
      await readPart(ctx, coverage, reportsPart, 'get_import_status', async () => {
        let skippedForBudget = 0;
        for (const c of toRead) {
          if (!ctx.budget.canSpend(1)) {
            skippedForBudget++;
            continue;
          }
          const op =
            c.report === 'transformation'
              ? PRODUCT_IMPORT_TRANSFORMATION_ERRORS
              : c.kind === 'products'
                ? PRODUCT_IMPORT_ERRORS
                : c.kind === 'offers'
                  ? OFFER_IMPORT_ERRORS
                  : PRICE_IMPORT_ERRORS;
          const r = await callMirakl<string>(ctx, conn, op, { path: { import: c.id } });
          readReports++;
          if (
            r.data.startsWith('PK') ||
            (r.contentType !== undefined && /^application\/(?!csv)/.test(r.contentType))
          ) {
            binaryReports++;
            continue;
          }
          for (const line of parseReport(r.data)) {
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
        return {
          value: undefined,
          partial:
            notRead > 0
              ? `${readReports} of ${withReport.length} error reports read (${notRead} not read: limit or call budget).`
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
      error_report: c.report === undefined ? 'none' : toRead.includes(c) ? 'read' : 'not read',
    }));
    const notes = [
      `Window: imports changed since ${since.slice(0, 10)}${clamped ? ` (the oldest date this report reads; ${MAX_WINDOW_DAYS} days)` : ''}.`,
      ...(found.length > withReport.length
        ? [`${found.length - withReport.length} failed import(s) have no error report to read.`]
        : []),
      ...(binaryReports > 0
        ? [
            `${binaryReports} error report(s) are spreadsheets and could not be grouped; download them from the Mirakl back office.`,
          ]
        : []),
      ...(coverageGapNote(coverage) === undefined ? [] : [coverageGapNote(coverage) as string]),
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
