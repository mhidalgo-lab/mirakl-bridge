// SPDX-License-Identifier: Apache-2.0
// Platform reference data: the codes other answers refer to (reason codes on refused or refunded lines, shipping
// types, carriers, offer states, channels, custom fields, locales). Cached per connection for the cache lifetime,
// because it changes rarely and is the same for every caller of the connection.
import { z } from 'zod';
import { callMirakl } from '../../mirakl/client.ts';
import { arr, bool, label, matches, obj, str } from '../../mirakl/normalize.ts';
import {
  ADDITIONAL_FIELDS,
  CARRIERS,
  CHANNELS,
  LOCALES,
  OFFER_STATES,
  type Operation,
  REASONS,
  SHIPPING_TYPES,
} from '../../mirakl/operations.ts';
import { shapeResult } from '../../output/result.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import { connectionArg, containsArg, formatArg, resolveConnection, where } from '../common.ts';
import { listReferenceDataOutput } from '../output-schemas.ts';

type Row = Record<string, string | boolean | undefined>;

interface Kind {
  readonly op: Operation;
  /** The array in the response. */
  readonly key: string;
  readonly columns: readonly string[];
  readonly row: (r: Record<string, unknown>) => Row;
}

const KINDS = {
  reasons: {
    op: REASONS,
    key: 'reasons',
    columns: ['code', 'label', 'type', 'shop_right'],
    row: (r) => ({
      code: str(r['code']),
      label: label(r),
      type: str(r['type']),
      shop_right: bool(r['shop_right']),
    }),
  },
  shipping_types: {
    op: SHIPPING_TYPES,
    key: 'shipping_types',
    columns: ['code', 'label', 'mandatory_tracking', 'click_and_collect', 'delivery_by_operator'],
    row: (r) => ({
      code: str(r['code']),
      label: label(r),
      mandatory_tracking: bool(r['mandatory_tracking']),
      click_and_collect: bool(r['click_and_collect']),
      delivery_by_operator: bool(r['delivery_by_operator']),
    }),
  },
  carriers: {
    op: CARRIERS,
    key: 'carriers',
    columns: ['code', 'label', 'standard_code', 'tracking_url'],
    row: (r) => ({
      code: str(r['code']),
      label: label(r),
      standard_code: str(r['standard_code']),
      tracking_url: str(r['tracking_url']),
    }),
  },
  offer_states: {
    op: OFFER_STATES,
    key: 'offer_states',
    columns: ['code', 'label', 'active'],
    row: (r) => ({ code: str(r['code']), label: label(r), active: bool(r['active']) }),
  },
  channels: {
    op: CHANNELS,
    key: 'channels',
    columns: ['code', 'label', 'description'],
    row: (r) => ({ code: str(r['code']), label: label(r), description: str(r['description']) }),
  },
  additional_fields: {
    op: ADDITIONAL_FIELDS,
    key: 'additional_fields',
    columns: ['code', 'label', 'entity', 'type', 'required'],
    row: (r) => ({
      code: str(r['code']),
      label: label(r),
      entity: str(r['entity']),
      type: str(r['type']),
      required: bool(r['required']),
    }),
  },
  locales: {
    op: LOCALES,
    key: 'locales',
    columns: ['code', 'label', 'platform_default'],
    row: (r) => ({ code: str(r['code']), label: label(r), platform_default: bool(r['platform_default']) }),
  },
} as const satisfies Record<string, Kind>;

const KIND_NAMES = Object.keys(KINDS) as Array<keyof typeof KINDS>;

export const listReferenceData: ToolDefinition = defineTool({
  name: 'list_reference_data',
  title: 'List platform reference data',
  description:
    'List one kind of platform reference data with codes and labels: reasons (refusal, refund, cancellation and incident reason codes), shipping_types, carriers (with their tracking URL templates), offer_states, channels, additional_fields (custom fields per entity) or locales. Use it to decode a code seen in an order, offer or error. Use list_value_lists for attribute value lists. Not paged.',
  kind: 'read',
  group: 'catalog',
  shopScope: 'global',
  roles: ['operator', 'seller'],
  cost: 1,
  inputSchema: z.object({
    connection: connectionArg,
    kind: z
      .enum(KIND_NAMES as [keyof typeof KINDS, ...Array<keyof typeof KINDS>])
      .describe('Which reference data.'),
    contains: containsArg,
    format: formatArg,
  }),
  outputSchema: listReferenceDataOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    const kind: Kind = KINDS[args.kind];
    const cacheKey = `reference|${conn.credentialId}|${args.kind}|${conn.locale ?? ''}`;
    // With the query cache on, it is the one cache of this data (ADR-0025).
    const metadata = ctx.cacheUse === undefined ? ctx.services.metadataCache : undefined;
    let all = metadata?.get(cacheKey) as Row[] | undefined;
    let cached = all !== undefined;
    if (all === undefined) {
      const { data, attempts } = await callMirakl(ctx, conn, kind.op);
      cached = attempts === 0;
      all = arr(obj(data)[kind.key]).map((r) => kind.row(obj(r)));
      metadata?.set(cacheKey, all);
    }
    const rows = all.filter((r) => matches(r, ['code', 'label'], args.contains));
    return shapeResult(ctx, {
      summary: `${rows.length}${rows.length === all.length ? '' : ` of ${all.length}`} ${args.kind.replace(/_/g, ' ')} on ${where(conn)}${cached ? ' (cached)' : ''}.`,
      format: args.format,
      blocks: [{ source: args.kind, rows, columns: kind.columns }],
      structured: { connection: conn.name, kind: args.kind, items: rows },
      meta: { rows: rows.length, cached },
    });
  },
});
