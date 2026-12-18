// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { isMbError } from '../../errors.ts';
import { compositeGaps, NO_GRANTS } from '../../grants.ts';
import { callMirakl } from '../../mirakl/client.ts';
import { describeConnection } from '../../mirakl/connection.ts';
import { isMiraklHost } from '../../mirakl/endpoints.ts';
import { num, obj, str } from '../../mirakl/normalize.ts';
import { ACCOUNT, SHOPS, VERSION as V01 } from '../../mirakl/operations.ts';
import { shapeResult } from '../../output/result.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import { VERSION } from '../../version.ts';
import { connectionArg } from '../common.ts';

const input = z.object({
  connection: connectionArg,
  probe: z
    .boolean()
    .default(true)
    .describe('true: check the connection with two small reads (health, then one authenticated read).'),
});

export const whoami: ToolDefinition = defineTool({
  name: 'whoami',
  title: 'Check connection and credential',
  description:
    'Show which Mirakl instance and credential this server uses: operator or seller role, how it authenticates, the shop for seller users, the configured connections and tools. Then check the connection with one health call and one authenticated read. Use it when calls fail with authentication or permission errors, when results look empty, or to see the connection names; other tools do not need it first. Not paged.',
  kind: 'read',
  group: 'core',
  shopScope: 'global',
  roles: ['operator', 'seller'],
  cost: 2,
  inputSchema: input,
  async handler(args, ctx) {
    const conn = ctx.connections.get(args.connection);
    const config = describeConnection(conn);
    const notes: string[] = [];
    if (!isMiraklHost(new URL(conn.apiBase).hostname)) {
      notes.push(
        'The instance address is not under mirakl.net. That is fine for a custom domain; if calls fail, check that the URL points at the API (…/api) and not at the back office.',
      );
    }
    let check: Record<string, unknown> = { status: 'skipped' };
    if (args.probe) {
      const steps: Record<string, string> = {};
      try {
        const v = await callMirakl(ctx, conn, V01);
        steps['health'] = 'ok';
        const version = str(obj(v.data)['version']);
        if (version !== undefined && /^[0-9A-Za-z.+_-]{1,40}$/.test(version))
          steps['platformVersion'] = version;
        if (conn.role === 'seller') {
          const a = obj((await callMirakl(ctx, conn, ACCOUNT)).data);
          steps['authenticated'] = 'ok';
          const shopId = num(a['shop_id']);
          if (shopId !== undefined) steps['shopId'] = String(shopId);
          const state = str(a['shop_state']);
          if (state !== undefined && /^[A-Z_]{1,20}$/.test(state)) steps['shopState'] = state;
        } else {
          await callMirakl(ctx, conn, SHOPS, { query: { max: 1 } });
          steps['authenticated'] = 'ok';
        }
        check = { status: 'ok', ...steps };
      } catch (error) {
        check = { status: 'failed', ...steps, code: isMbError(error) ? error.code : 'MB_INTERNAL' };
        if (isMbError(error) && error.hint) notes.push(error.hint);
      }
    }
    const grants = ctx.grants ?? NO_GRANTS;
    const gaps = compositeGaps(grants.composites, ctx.grantedTools, conn.role);
    for (const gap of gaps) {
      notes.push(
        `${gap.tool} reads through ${gap.missing.join(', ')}, which this server does not serve to you: those parts will be skipped and marked "not granted" in its answer. ${grants.toolsAdvice ?? 'Ask whoever runs this server to serve them to you.'}`,
      );
    }
    if (grants.hiddenByBudget.length > 0) {
      notes.push(
        grants.budgetReason === undefined
          ? `Hidden by the call budget (${ctx.budget.limit} upstream requests per call): ${grants.hiddenByBudget.join(', ')}. Raise MB_CALL_BUDGET to serve them.`
          : `Hidden by the call budget (${ctx.budget.limit} upstream requests per call; ${grants.budgetReason}): ${grants.hiddenByBudget.join(', ')}.`,
      );
    }
    const connections = ctx.connections.all().map((c) => ({
      name: c.name,
      instance: c.apiBase,
      role: c.role,
      auth: c.auth.kind,
      default: c.name === ctx.connections.defaultName,
    }));
    const rows = Object.entries(config).map(([setting, value]) => ({ setting, value }));
    const checkRows = Object.entries(check).map(([step, value]) => ({ step, value: String(value) }));
    return shapeResult(ctx, {
      summary: `mirakl-bridge ${VERSION}: connection "${conn.name}" (${conn.role}, ${conn.auth.kind}); connection check ${String(check['status'])}.`,
      notes: [...notes, 'Unofficial project, not affiliated with or endorsed by Mirakl. Read-only.'],
      // Configuration is ours; the check rows carry a platform version and a shop state read from Mirakl, so all
      // tables go through the same shaper and envelope.
      blocks: [
        { source: 'configuration', rows, columns: ['setting', 'value'] },
        { source: 'connection check', rows: checkRows, columns: ['step', 'value'] },
        {
          source: 'connections',
          rows: connections,
          columns: ['name', 'instance', 'role', 'auth', 'default'],
        },
      ],
      structured: {
        version: VERSION,
        connection: config,
        connections,
        check,
        tools: ctx.grantedTools,
        callBudget: ctx.budget.limit,
        compositeGaps: gaps,
        hiddenByBudget: [...grants.hiddenByBudget],
        ...(grants.budgetReason === undefined ? {} : { budgetReason: grants.budgetReason }),
      },
    });
  },
});
