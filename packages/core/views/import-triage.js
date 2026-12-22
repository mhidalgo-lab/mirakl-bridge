// SPDX-License-Identifier: Apache-2.0
// report_import_triage: the error lines grouped by reason, the imports they come from, and what was read.

function report(data) {
  if (!Array.isArray(data.groups) || !Array.isArray(data.items) || !Array.isArray(data.coverage))
    return undefined;
  const coverage = rowsOf(data.coverage);
  const { gaps, nothing } = readingOf(coverage);
  const none = (text) => el('p', 'muted', gaps ? 'Nothing listed, but not everything was read.' : text);
  const groups = rowsOf(data.groups);
  const imports = rowsOf(data.items);
  const since = isObject(data.window) ? data.window.since : undefined;
  return [
    gaps
      ? incomplete(
          nothing
            ? 'No part of this report could be read: nothing below says whether imports failed.'
            : 'Counts are lower bounds; see "What was read".',
        )
      : undefined,
    since === undefined ? undefined : el('p', 'muted', 'Imports changed since ', value(since), '.'),
    el(
      'section',
      '',
      heading(2, 'Errors by reason'),
      groups.length === 0
        ? none('No error line was grouped.')
        : table(
            'Error groups',
            [
              { key: 'reason', label: 'Reason', long: true },
              { key: 'kind', label: 'Kind' },
              { key: 'error_code', label: 'Code' },
              { key: 'lines', label: 'Lines', number: true },
              { key: 'imports', label: 'Imports', number: true },
              { key: 'category', label: 'Category' },
              { key: 'who_must_act', label: 'Who must act' },
              { key: 'next_step', label: 'Next step', long: true },
            ],
            groups,
          ),
    ),
    el(
      'section',
      '',
      heading(2, 'Failed or partly rejected imports'),
      imports.length === 0
        ? none('No failed import in this result.')
        : table(
            'Imports',
            [
              { key: 'import_id', label: 'Import' },
              { key: 'kind', label: 'Kind' },
              { key: 'shop_id', label: 'Shop', number: true },
              { key: 'status', label: 'Status' },
              { key: 'created', label: 'Created' },
              { key: 'lines_in_error', label: 'Lines in error', number: true },
              { key: 'error_report', label: 'Error report' },
            ],
            imports,
          ),
    ),
    coverageSection(coverage),
  ];
}

start('Import errors', report, { report: true });
