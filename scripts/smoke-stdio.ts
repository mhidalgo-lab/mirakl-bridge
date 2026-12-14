// SPDX-License-Identifier: Apache-2.0
// pnpm smoke:stdio — the built CLI (apps/cli/dist) as an MCP client would run it, against the fake upstream on
// loopback. Run after `pnpm build`.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { serveFake } from '../apps/cli/test/fake-server.ts';
import { CORE_TOOLS, DEFAULT_GROUPS } from '../packages/core/src/index.ts';
import { FAKE_OPERATOR_KEY, FakeMirakl } from '../packages/core/test/harness/index.ts';

const BIN = fileURLToPath(new URL('../apps/cli/dist/index.mjs', import.meta.url));
/** Same budget as catalogue.test.ts. */
const TOOLS_LIST_BUDGET_BYTES = 40_000;
/** An operator connection with default configuration: every tool of the default groups (accounting is opt-in). */
const EXPECTED_TOOLS = CORE_TOOLS.filter((t) => (DEFAULT_GROUPS as readonly string[]).includes(t.group));

if (!existsSync(BIN)) {
  console.error('smoke:stdio: apps/cli/dist/index.mjs is missing. Run pnpm build first.');
  process.exit(1);
}

const upstream = await serveFake(new FakeMirakl());
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [BIN],
  env: {
    PATH: process.env['PATH'] ?? '',
    MB_URL: 'https://harbor-lane.mirakl.net',
    MB_TOKEN: FAKE_OPERATOR_KEY,
    MB_TEST_ENDPOINT: upstream.endpoint,
  },
  stderr: 'ignore',
});
const client = new Client({ name: 'smoke', version: '0.0.0' });
const failures: string[] = [];
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

try {
  await client.connect(transport);
  const list = await client.listTools();
  const size = JSON.stringify(list).length;
  check(
    list.tools.length === EXPECTED_TOOLS.length,
    `tools/list has ${EXPECTED_TOOLS.length} tools for an operator (${list.tools.length})`,
  );
  check(size <= TOOLS_LIST_BUDGET_BYTES, `tools/list is ${size} bytes (budget ${TOOLS_LIST_BUDGET_BYTES})`);
  const calls: Array<[string, Record<string, unknown>, RegExp]> = [
    ['whoami', {}, /connection check ok/],
    ['search_orders', { states: ['SHIPPING'] }, /1 of 1 order\(s\)/],
    ['diagnose_order', { commercial_id: 'ORD-1001' }, /Checked 2 order\(s\)/],
    ['get_import_status', { kind: 'products', import_id: 5002 }, /error report/],
  ];
  for (const [name, args, expect] of calls) {
    const r = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: Array<{ text?: string }>;
    };
    const text = r.content.map((c) => c.text ?? '').join('\n');
    check(
      r.isError !== true && expect.test(text) && text.includes('<untrusted-data'),
      `${name} answers inside the envelope`,
    );
  }
} finally {
  await client.close().catch(() => undefined);
  await upstream.close();
}
if (failures.length > 0) process.exitCode = 1;
