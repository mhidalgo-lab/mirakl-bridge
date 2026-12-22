// SPDX-License-Identifier: Apache-2.0
// `mirakl-bridge doctor --clients` (ADR-0034): read the client files, report on the entries that are ours. Strictly
// read-only, no network, and nothing from a file is printed except an entry's name when it is plainly a name.
import { cleanText } from '@mirakl-bridge/core';
import { checkEntry, type Deprecation, entryKind, type Finding } from './entries.ts';
import { type ConfigFile, configFiles, type Host } from './locations.ts';
import { readConfigFile } from './read.ts';

/** How many entries of ours are reported for one file. */
const MAX_ENTRIES = 500;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A path for the screen: control, bidi and zero-width characters and line breaks removed. */
export const printable = (text: string): string => cleanText(text).replace(/[\n\t]/g, ' ');

/** An entry's name when it looks like a label; anything else could be a secret pasted in the wrong place. */
function entryName(name: string, index: number): string {
  const label =
    /^[A-Za-z0-9 _.:-]{1,32}$/.test(name) && !/mb[adr]_/i.test(name) && !/[A-Za-z0-9]{24}/.test(name);
  return label ? `"${name}"` : `number ${index + 1}`;
}

/** Every server entry of a parsed file, those of Claude Code's per-project settings included. */
function entriesOf(file: ConfigFile, document: unknown): Array<{ name: string; entry: unknown }> {
  const out: Array<{ name: string; entry: unknown }> = [];
  const collect = (container: unknown): void => {
    if (!isObj(container)) return;
    for (const key of file.keys) {
      const servers = container[key];
      if (!isObj(servers)) continue;
      for (const [name, entry] of Object.entries(servers)) out.push({ name, entry });
    }
  };
  collect(document);
  if (file.client === 'claude-code' && isObj(document) && isObj(document['projects'])) {
    for (const project of Object.values(document['projects'])) collect(project);
  }
  return out;
}

export async function checkClients(
  host: Host,
  out: (line: string) => void,
  deprecated?: readonly Deprecation[],
): Promise<number> {
  let files = 0;
  let entries = 0;
  let problems = 0;
  let warnings = 0;
  out('Client configuration files (read only; no value from them is printed):');
  const report = (finding: Finding, indent: string): void => {
    if (finding.level === 'problem') problems++;
    else warnings++;
    out(`${indent}${finding.level}: ${finding.message}`);
  };
  const checkFile = async (file: ConfigFile): Promise<void> => {
    const read = await readConfigFile(file);
    if (read.kind === 'absent') return;
    files++;
    const title = `\n${printable(file.path)} (${file.label})`;
    if (read.kind !== 'parsed') {
      out(title);
      report(
        read.kind === 'broken'
          ? { level: 'problem', message: `The file is ${read.why}: the client cannot read its servers.` }
          : { level: 'warning', message: `The file was not checked: ${read.why}.` },
        '  ',
      );
      return;
    }
    let mine = 0;
    for (const [index, { name, entry }] of entriesOf(file, read.document).entries()) {
      const kind = entryKind(entry);
      if (kind === undefined) continue;
      if (mine === MAX_ENTRIES) {
        report(
          { level: 'warning', message: `Only the first ${MAX_ENTRIES} entries of this file were checked.` },
          '  ',
        );
        break;
      }
      if (mine === 0) out(title);
      mine++;
      entries++;
      const found = checkEntry(entry, kind, file.client, deprecated);
      // Claude Code refuses an address without a type.
      const claude = file.client === 'claude-code' || file.label === 'project, Claude Code';
      if (claude && isObj(entry) && typeof entry['url'] === 'string' && entry['type'] === undefined)
        found.push({
          level: 'problem',
          message: 'Claude Code needs "type": "http" next to a server address.',
        });
      out(`  entry ${entryName(name, index)} (${kind})${found.length === 0 ? ': ok' : ''}`);
      for (const finding of found) report(finding, '    ');
    }
  };
  for (const file of configFiles(host)) {
    try {
      await checkFile(file);
    } catch {
      // One file of unexpected content does not stop the others. The error is not repeated: it may quote the file.
      out(`\n${printable(file.path)} (${file.label})`);
      report({ level: 'problem', message: 'This file could not be checked.' }, '  ');
    }
  }
  out(
    files === 0
      ? '\nNo client configuration file was found in the known places.'
      : `\nRead ${files} file(s), ${entries} mirakl-bridge entr${entries === 1 ? 'y' : 'ies'}: ${problems} problem(s), ${warnings} warning(s).`,
  );
  return problems === 0 ? 0 : 1;
}
