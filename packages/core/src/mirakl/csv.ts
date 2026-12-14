// SPDX-License-Identifier: Apache-2.0
// A small, defensive CSV reader for Mirakl file exports (web-only: plain strings in, plain data out). It copes with
// what exports do in practice: a byte-order mark, `;` or `,` or tab as the delimiter (detected from the header line),
// quoted fields with doubled quotes and line breaks inside, CRLF, ragged rows and blank lines. It never throws on odd
// input: it returns what it could read. Everything it returns is upstream text and must go inside the envelope.

export interface ParsedCsv {
  readonly delimiter: string;
  /** Header names as sent. */
  readonly header: readonly string[];
  /** Data records, each as an array of fields (a short record is padded by the caller, not here). */
  readonly records: readonly (readonly string[])[];
}

const DELIMITERS = [';', ',', '\t', '|'] as const;

/** The delimiter that splits the header line (outside quotes) into the most fields; `;` on a tie. */
function detectDelimiter(text: string): string {
  const end = text.search(/\r|\n/);
  const line = end === -1 ? text : text.slice(0, end);
  let best: string = ';';
  let bestCount = 0;
  for (const d of DELIMITERS) {
    let n = 0;
    let quoted = false;
    for (const ch of line) {
      if (ch === '"') quoted = !quoted;
      else if (ch === d && !quoted) n++;
    }
    if (n > bestCount) {
      best = d;
      bestCount = n;
    }
  }
  return best;
}

export function parseCsv(input: string): ParsedCsv {
  const text = input.startsWith('﻿') ? input.slice(1) : input;
  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let touched = false;
  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    // A blank line is a row with one empty field: skip it.
    if (!(row.length === 1 && row[0] === '' && !touched)) rows.push(row);
    row = [];
    touched = false;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === '') {
      quoted = true;
      touched = true;
    } else if (ch === delimiter) {
      endField();
      touched = true;
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else {
      field += ch;
      touched = true;
    }
  }
  if (field !== '' || row.length > 0 || touched) endRow();
  const [header = [], ...records] = rows;
  return { delimiter, header: header.map((h) => h.trim()), records };
}
