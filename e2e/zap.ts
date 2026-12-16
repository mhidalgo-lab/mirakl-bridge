// SPDX-License-Identifier: Apache-2.0
// Runs the OWASP ZAP baseline scan (passive rules plus a short spider) against a stack started with
//   node e2e/stack.ts --serve --suite --info <file>
// twice: signed out, then as the owner (their session cookie goes in through a ZAP replacer rule). Needs Docker.
//   node e2e/zap.ts <info-file> [report-dir]
// Any alert that .zap/rules.tsv does not IGNORE fails the run (warnings included).
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The official image, pinned by digest (a moving tag would change the rules under our feet; bump it on purpose).
const IMAGE =
  'ghcr.io/zaproxy/zaproxy@sha256:781a2bdaea47324e7bab583e2263f21d257b0aee61ed51521a5be45f5f5081ef';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const [infoFile, reportArg] = process.argv.slice(2);
if (infoFile === undefined) {
  console.error('usage: node e2e/zap.ts <info-file> [report-dir]');
  process.exit(2);
}
const info = JSON.parse(readFileSync(infoFile, 'utf8')) as Record<string, string>;
const base = (info['ZAP_TARGET'] ?? info['E2E_BASE_URL']) as string;
const reports = reportArg ?? `${ROOT}node_modules/.cache/zap`;
mkdirSync(reports, { recursive: true });
chmodSync(reports, 0o777); // the scanner runs as an unprivileged user inside the container

function scan(label: string, cookie: string | undefined): number {
  const rules: Array<{ name: string; header: string; value: string }> = [];
  if (cookie !== undefined) rules.push({ name: 'owner-session', header: 'Cookie', value: cookie });
  // The spider must not press buttons: a POST of the sign-out form (it is on every page, with a valid token) would end
  // the owner's session after a few requests, and the delete forms would remove what the scan wants to read.
  const spider = [
    '-config spider.postform=false',
    '-config globalexcludeurl.url_list.url(0).regex=.*/auth/sign-out.*',
    '-config globalexcludeurl.url_list.url(0).enabled=true',
  ];
  const replacer = rules.flatMap((r, i) => [
    `-config replacer.full_list(${i}).description=${r.name}`,
    `-config replacer.full_list(${i}).enabled=true`,
    `-config replacer.full_list(${i}).matchtype=REQ_HEADER`,
    `-config replacer.full_list(${i}).matchstr=${r.header}`,
    `-config replacer.full_list(${i}).regex=false`,
    `-config replacer.full_list(${i}).replacement=${r.value}`,
  ]);
  const args = [
    'run',
    '--rm',
    '--network',
    'host',
    '-v',
    `${reports}:/zap/wrk:rw`,
    '-v',
    `${ROOT}.zap/rules.tsv:/zap/wrk/rules.tsv:ro`,
    IMAGE,
    'zap-baseline.py',
    '-t',
    base,
    '-c',
    'rules.tsv',
    '-r',
    `${label}.html`,
    '-J',
    `${label}.json`,
    '-m',
    '2',
    '-z',
    [...spider, ...replacer].join(' '),
  ];
  console.log(`zap: ${label} scan of ${base}`);
  return spawnSync('docker', args, { stdio: 'inherit' }).status ?? 1;
}

// The owner first: some pages ask for a recent sign-in, which the cookie has for ten minutes only.
const owner = info['ZAP_COOKIE'] === undefined ? 0 : scan('owner', info['ZAP_COOKIE']);
const signedOut = scan('signed-out', undefined);
console.log(`zap: signed-out exit ${signedOut}, owner exit ${owner} (0 = clean; reports in ${reports})`);
process.exit(signedOut === 0 && owner === 0 ? 0 : 1);
