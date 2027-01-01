// SPDX-License-Identifier: Apache-2.0
// The operator's catalog model: hierarchies (categories), product attributes and value lists. These are the
// definitions seller product files are validated against, so most "my products are rejected" questions start here.
import { z } from 'zod';
import { callMirakl } from '../../mirakl/client.ts';
import { arr, bool, label, matches, num, obj, str } from '../../mirakl/normalize.ts';
import { ATTRIBUTES, HIERARCHIES, VALUE_LISTS } from '../../mirakl/operations.ts';
import { shapeResult } from '../../output/result.ts';
import { defineTool, type ToolDefinition } from '../../tool.ts';
import { codeArg, connectionArg, containsArg, formatArg, resolveConnection, where } from '../common.ts';
import {
  listHierarchiesOutput,
  listProductAttributesOutput,
  listValueListsOutput,
} from '../output-schemas.ts';

const maxLevelArg = z
  .number()
  .int()
  .min(0)
  .max(20)
  .optional()
  .describe('How many child levels below the hierarchy to include. Default: all.');

export const listHierarchies: ToolDefinition = defineTool({
  name: 'list_hierarchies',
  title: 'List catalog hierarchies',
  description:
    'List the catalog hierarchies (categories) of the marketplace: code, label, level and parent, below one hierarchy code or the whole tree. Use it to find the category code a product or attribute belongs to. Use list_product_attributes for the attributes required in a category. Not paged.',
  kind: 'read',
  group: 'catalog',
  shopScope: 'global',
  roles: ['operator', 'seller'],
  cost: 1,
  inputSchema: z.object({
    connection: connectionArg,
    hierarchy: codeArg('Hierarchy (category) code to start from. Default: the whole tree.'),
    max_level: maxLevelArg,
    contains: containsArg,
    format: formatArg,
  }),
  outputSchema: listHierarchiesOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    const { data } = await callMirakl(ctx, conn, HIERARCHIES, {
      query: { hierarchy: args.hierarchy, max_level: args.max_level },
    });
    const all = arr(obj(data)['hierarchies']).map((h) => {
      const r = obj(h);
      return {
        code: str(r['code']),
        label: label(r),
        level: num(r['level']),
        parent_code: str(r['parent_code']),
      };
    });
    const rows = all.filter((r) => matches(r, ['code', 'label'], args.contains));
    return shapeResult(ctx, {
      summary: `${rows.length}${rows.length === all.length ? '' : ` of ${all.length}`} hierarch${rows.length === 1 ? 'y' : 'ies'} on ${where(conn)}.`,
      notes:
        all.length === 0 && args.hierarchy !== undefined
          ? [
              'Mirakl returned nothing for this hierarchy code: check it with list_hierarchies (no arguments).',
            ]
          : [],
      format: args.format,
      blocks: [{ source: 'hierarchies', rows, columns: ['code', 'label', 'level', 'parent_code'] }],
      structured: { connection: conn.name, items: rows },
      meta: { rows: rows.length },
    });
  },
});

export const listProductAttributes: ToolDefinition = defineTool({
  name: 'list_product_attributes',
  title: 'List product attributes',
  description:
    'List the product attributes the operator defined, for one hierarchy (category) or all: code, label, type, whether required, the value list a LIST attribute uses, variant flag and hierarchy. Use it when seller products are rejected for a missing or invalid attribute. Use list_value_lists for the allowed values of a list. Not paged.',
  kind: 'read',
  group: 'catalog',
  shopScope: 'global',
  roles: ['operator', 'seller'],
  cost: 1,
  inputSchema: z.object({
    connection: connectionArg,
    hierarchy: codeArg('Hierarchy (category) code. Default: every attribute.'),
    max_level: maxLevelArg,
    contains: containsArg,
    format: formatArg,
  }),
  outputSchema: listProductAttributesOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    const { data } = await callMirakl(ctx, conn, ATTRIBUTES, {
      query: { hierarchy: args.hierarchy, max_level: args.max_level },
    });
    const all = arr(obj(data)['attributes']).map((a) => {
      const r = obj(a);
      const params = arr(r['type_parameters']).map(obj);
      const listParam = params.find((p) => str(p['name']) === 'LIST_CODE');
      return {
        code: str(r['code']),
        label: label(r),
        type: str(r['type']),
        required: bool(r['required']),
        requirement_level: str(r['requirement_level']),
        value_list: str(r['values_list']) ?? (listParam === undefined ? undefined : str(listParam['value'])),
        variant: bool(r['variant']),
        hierarchy: str(r['hierarchy_code']),
      };
    });
    const rows = all.filter((r) => matches(r, ['code', 'label'], args.contains));
    const required = rows.filter((r) => r.required === true || r.requirement_level === 'REQUIRED').length;
    return shapeResult(ctx, {
      summary: `${rows.length}${rows.length === all.length ? '' : ` of ${all.length}`} attribute(s), ${required} required, on ${where(conn)}.`,
      notes:
        all.length === 0 && args.hierarchy !== undefined
          ? [
              'Mirakl returned nothing for this hierarchy code: check it with list_hierarchies (no arguments).',
            ]
          : [],
      format: args.format,
      blocks: [
        {
          source: 'attributes',
          rows,
          columns: [
            'code',
            'label',
            'type',
            'required',
            'requirement_level',
            'value_list',
            'variant',
            'hierarchy',
          ],
        },
      ],
      structured: { connection: conn.name, items: rows },
      meta: { rows: rows.length },
    });
  },
});

export const listValueLists: ToolDefinition = defineTool({
  name: 'list_value_lists',
  title: 'List value lists',
  description:
    'Show the allowed codes and labels of one enumeration by its code (colours, sizes, materials…), or every enumeration with how many entries it holds. Use it when a seller file is refused because a value is not accepted. Which enumeration a field uses: list_product_attributes. Not paged.',
  kind: 'read',
  group: 'catalog',
  shopScope: 'global',
  roles: ['operator', 'seller'],
  cost: 1,
  inputSchema: z.object({
    connection: connectionArg,
    code: codeArg('Value list code. Default: every list, without values.'),
    contains: containsArg,
    format: formatArg,
  }),
  outputSchema: listValueListsOutput,
  async handler(args, ctx) {
    const conn = resolveConnection(ctx, args, ['operator', 'seller']);
    const { data } = await callMirakl(ctx, conn, VALUE_LISTS, { query: { code: args.code } });
    const lists = arr(obj(data)['values_lists']).map(obj);
    if (args.code !== undefined) {
      const all = lists.flatMap((l) =>
        arr(l['values']).map((v) => ({
          list: str(l['code']),
          code: str(obj(v)['code']),
          label: label(obj(v)),
        })),
      );
      const rows = all.filter((r) => matches(r, ['code', 'label'], args.contains));
      return shapeResult(ctx, {
        summary: `${rows.length}${rows.length === all.length ? '' : ` of ${all.length}`} value(s) in ${lists.length} list(s) on ${where(conn)}.`,
        notes:
          lists.length === 0
            ? ['No value list has this code. Run list_value_lists without code to see the codes.']
            : [],
        format: args.format,
        blocks: [{ source: 'values', rows, columns: ['list', 'code', 'label'] }],
        structured: { connection: conn.name, items: rows },
        meta: { rows: rows.length },
      });
    }
    const all = lists.map((l) => ({
      code: str(l['code']),
      label: label(l),
      values: arr(l['values']).length,
    }));
    const rows = all.filter((r) => matches(r, ['code', 'label'], args.contains));
    return shapeResult(ctx, {
      summary: `${rows.length}${rows.length === all.length ? '' : ` of ${all.length}`} value list(s) on ${where(conn)}.`,
      format: args.format,
      blocks: [{ source: 'value lists', rows, columns: ['code', 'label', 'values'] }],
      structured: { connection: conn.name, items: rows },
      meta: { rows: rows.length },
    });
  },
});
