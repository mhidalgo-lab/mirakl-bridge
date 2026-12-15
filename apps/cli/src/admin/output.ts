// SPDX-License-Identifier: Apache-2.0
// Human-readable output of `admin`: aligned tables and key/value blocks. `--json` prints the API's JSON instead.
export type Row = Record<string, unknown>;

const DATE_KEYS = /(?:At|^at)$/;

export function cell(key: string, value: unknown): string {
  if (value === undefined || value === null) return '-';
  if (typeof value === 'number' && DATE_KEYS.test(key) && value > 1e11) return new Date(value).toISOString();
  if (Array.isArray(value)) return value.join(',');
  if (typeof value === 'object') {
    const v = value as Row;
    if ('status' in v) return String(v['status']) + (v['errorCode'] ? ` (${String(v['errorCode'])})` : '');
    return JSON.stringify(value);
  }
  return String(value).replace(/[\r\n\t]+/g, ' ');
}

export function table(columns: readonly string[], rows: readonly Row[]): string {
  if (rows.length === 0) return '(none)';
  const cells = rows.map((r) => columns.map((c) => cell(c, r[c])));
  const widths = columns.map((c, i) => Math.max(c.length, ...cells.map((r) => (r[i] as string).length)));
  const line = (parts: readonly string[]): string =>
    parts
      .map((p, i) => p.padEnd(widths[i] as number))
      .join('  ')
      .trimEnd();
  return [line(columns.map((c) => c.toUpperCase())), ...cells.map(line)].join('\n');
}

export function block(columns: readonly string[], row: Row): string {
  const width = Math.max(...columns.map((c) => c.length));
  return columns
    .filter((c) => row[c] !== undefined)
    .map((c) => `${c.padEnd(width)}  ${cell(c, row[c])}`)
    .join('\n');
}
