// SPDX-License-Identifier: Apache-2.0
// update_order_tracking (OR23, ADR-0024): sets the carrier and tracking number of an order. Mirakl takes either a carrier
// code from its carrier list (list_reference_data kind carriers) or a free carrier name with an optional tracking
// URL. Planned from the order as it is now (OR11), sent once after a person approves, then read back.
import { z } from 'zod';
import type { ToolContext } from '../../context.ts';
import { ErrorCode, MbError } from '../../errors.ts';
import { obj, orderRow, str } from '../../mirakl/normalize.ts';
import { UPDATE_TRACKING } from '../../mirakl/operations.ts';
import { defineWriteTool, type ToolDefinition } from '../../tool.ts';
import { APPROVAL_SENTENCE, approvalIdArg, EXPERIMENTAL_PREFIX, isShownAsSent } from '../../writes/common.ts';
import type { PreviewChange, WritePlan } from '../../writes/types.ts';
import { assertShopGranted, codeArg, connectionArg, orderIdArg, resolveConnection } from '../common.ts';
import { fetchOrderById } from '../orders/fetch.ts';

const ROLES = ['operator', 'seller'] as const;
/** States in which the carrier of an order is still being set or corrected. */
const TRACKABLE = ['SHIPPING', 'SHIPPED'];

/** Printable ASCII without the backslash, which a URL parser reads as a slash. */
const URL_CHARS_RE = /^[\x21-\x5b\x5d-\x7e]+$/;

/**
 * An https address whose host a person can read as written: ASCII only (a host in another script has to be given in
 * its punycode form), no IP address, and the typed authority is the host the URL parser finds, so no user name,
 * percent-encoding or number that reads as another address.
 */
const httpsUrl = (s: string): boolean => {
  if (!URL_CHARS_RE.test(s) || !isShownAsSent(s)) return false;
  const authority = /^https:\/\/([^/?#]*)/i.exec(s)?.[1];
  if (authority === undefined) return false;
  try {
    const u = new URL(s);
    // An address by number names no carrier and can point into a private network.
    if (u.hostname.startsWith('[') || /^[0-9.]+$/.test(u.hostname)) return false;
    return u.host === authority.toLowerCase();
  } catch {
    return false;
  }
};

/** Whether the host of `url` is one of `domains` or below one. */
const onDomain = (url: string, domains: readonly string[]): boolean => {
  const host = new URL(url).hostname;
  return domains.some((d) => host === d || host.endsWith(`.${d}`));
};

const input = z.object({
  connection: connectionArg,
  order_id: orderIdArg.unwrap().describe('The order to set tracking on (one seller order, e.g. ORD-1002-A).'),
  carrier_code: codeArg(
    'Carrier code from the marketplace carrier list (list_reference_data kind carriers), e.g. NORTHWIND. Give this or carrier_name.',
  ),
  carrier_name: z
    .string()
    .regex(
      /^[\p{L}\p{N} .,&'()_/-]{1,100}$/u,
      "a carrier name: letters, digits, spaces and . , & ' ( ) _ / -",
    )
    // The approval joins repeated spaces and trims them, so a name with those is not shown as sent.
    .refine(
      (s) => isShownAsSent(s) && s === s.trim() && !s.includes('  '),
      'a carrier name without invisible characters and without leading, trailing or repeated spaces',
    )
    .optional()
    .describe(
      'Carrier name when it is not in the carrier list, e.g. "Harbor Freight Co". Give this or carrier_code.',
    ),
  carrier_url: z
    .string()
    .max(500)
    .refine(httpsUrl, 'an https URL without credentials')
    .optional()
    .describe('Tracking page of the carrier (https), only with carrier_name.'),
  tracking_number: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/, 'a tracking number: letters, digits and . _ / - only')
    .describe('The parcel tracking number, e.g. NW123456789.'),
  approval_id: approvalIdArg,
});

const invalid = (message: string, hint: string, details?: Record<string, unknown>): MbError =>
  new MbError(ErrorCode.InputInvalid, message, { hint, ...(details === undefined ? {} : { details }) });

/** The order as it is now: one OR11 request; refuses an order outside the grant. */
async function currentOrder(ctx: ToolContext, args: z.infer<typeof input>) {
  const conn = resolveConnection(ctx, args, ROLES);
  const order = await fetchOrderById(ctx, conn, args.order_id);
  const row = orderRow(order);
  assertShopGranted(conn, row.shop_id, 'order');
  return { conn, row, tracking: trackingOf(order) };
}

/** The carrier and tracking an order shows now (upstream values: preview values only). */
function trackingOf(order: unknown): { carrier: string | null; number: string | null } {
  const o = obj(order);
  return {
    carrier: str(o['shipping_carrier_code']) ?? str(o['shipping_company']) ?? null,
    number: str(o['shipping_tracking']) ?? null,
  };
}

export const updateOrderTracking: ToolDefinition = defineWriteTool({
  name: 'update_order_tracking',
  title: 'Set order tracking',
  description: `${EXPERIMENTAL_PREFIX} Update the tracking number and carrier of an order in SHIPPING or SHIPPED (Mirakl OR23). Pass carrier_code from the carriers reference list, or carrier_name plus an optional https carrier_url. list_shipments lists the existing parcels. ${APPROVAL_SENTENCE} Up to 3 Mirakl requests: read the order, the write, read it back.`,
  kind: 'write',
  shopScope: 'check',
  roles: ROLES,
  cost: 3,
  inputSchema: input,
  write: {
    experimental: true,
    planCost: 1,
    readBackCost: 1,
    plan: async (args, ctx): Promise<WritePlan> => {
      const byCode = args.carrier_code !== undefined;
      if (byCode === (args.carrier_name !== undefined)) {
        throw invalid(
          'Give exactly one of carrier_code and carrier_name.',
          'Use carrier_code for a carrier in the marketplace list (list_reference_data kind carriers), carrier_name for any other carrier.',
        );
      }
      if (byCode && args.carrier_url !== undefined) {
        throw invalid(
          'carrier_url goes with carrier_name, not with carrier_code.',
          'A carrier from the list already has its tracking page; leave carrier_url out.',
        );
      }
      const domains = ctx.writes?.carrierDomains ?? [];
      if (args.carrier_url !== undefined && domains.length > 0 && !onDomain(args.carrier_url, domains)) {
        throw invalid(
          'The carrier_url is not on a carrier domain this server allows; nothing was sent.',
          `Allowed domains and their subdomains (MB_WRITE_CARRIER_DOMAINS): ${domains.join(', ')}. Leave carrier_url out, or ask the administrator.`,
        );
      }
      const { conn, row, tracking } = await currentOrder(ctx, args);
      if (row.state === undefined || !TRACKABLE.includes(row.state)) {
        throw invalid(
          `Order ${args.order_id} is not in SHIPPING or SHIPPED, so its tracking cannot be set; nothing was sent.`,
          'Tracking is set while the order is in SHIPPING (or corrected once SHIPPED). get_order shows its state.',
          { state: row.state ?? null },
        );
      }
      const body = {
        ...(byCode ? { carrier_code: args.carrier_code } : { carrier_name: args.carrier_name }),
        ...(args.carrier_url === undefined ? {} : { carrier_url: args.carrier_url }),
        tracking_number: args.tracking_number,
      };
      const changes: PreviewChange[] = [
        { label: 'Shop', before: row.shop_name ?? null },
        { label: 'Carrier', before: tracking.carrier, after: args.carrier_code ?? args.carrier_name ?? null },
        // Verbatim, never shortened: a person approves the whole address a customer will be given.
        ...(args.carrier_url === undefined
          ? []
          : [{ label: 'Carrier tracking page', after: args.carrier_url, verbatim: true }]),
        { label: 'Tracking number', before: tracking.number, after: args.tracking_number },
      ];
      return {
        connection: conn,
        operation: UPDATE_TRACKING,
        request: { path: { order_id: args.order_id }, body: { kind: 'json', value: body } },
        summary: `Set the carrier and tracking number of order ${args.order_id} (connection "${conn.name}").`,
        changes,
        notes: ['The customer can see the carrier and tracking number once Mirakl has them.'],
        targets: [args.order_id],
      };
    },
    readBack: async (plan, _response, ctx) => {
      const order = await fetchOrderById(ctx, plan.connection, plan.targets[0] ?? '');
      const t = trackingOf(order);
      return [
        { label: 'Carrier now', after: t.carrier },
        { label: 'Tracking number now', after: t.number },
      ];
    },
  },
});
