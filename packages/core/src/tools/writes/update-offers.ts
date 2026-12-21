// SPDX-License-Identifier: Apache-2.0
// update_offers (OF24, ADR-0024): changes the price, quantity or state of up to 10 of a shop's offers. OF24 replaces
// every field of an offer, so each offer is read in full (OF22) and sent back with every field the read returned and
// only the asked-for ones changed; a field the read does not return is reset by Mirakl, which the preview says. Never
// sends `delete`. A large price change or a quantity going to zero needs its own confirmation. Asynchronous: Mirakl
// answers an import id, tracked with get_import_status (OF02).
import { z } from 'zod';
import { ErrorCode, isMbError, MbError } from '../../errors.ts';
import { callMirakl } from '../../mirakl/client.ts';
import { num, obj, str } from '../../mirakl/normalize.ts';
import { OFFER, UPDATE_OFFERS } from '../../mirakl/operations.ts';
import { defineWriteTool, type ToolDefinition } from '../../tool.ts';
import { APPROVAL_SENTENCE, approvalIdArg, EXPERIMENTAL_PREFIX } from '../../writes/common.ts';
import { DEFAULT_PRICE_CHANGE_PCT } from '../../writes/memory.ts';
import type { PreviewChange, WriteConfirmation, WritePlan } from '../../writes/types.ts';
import { assertShopGranted, connectionArg, offerIdArg, resolveConnection } from '../common.ts';

const ROLES = ['seller'] as const;
/** Most offers one call changes (ADR-0024). */
export const MAX_OFFERS_PER_CALL = 10;

/** Offer fields OF24 accepts (assumed, P7-09 verifies): copied from the OF22 read when it returned them. */
const COPIED_FIELDS = [
  'description',
  'internal_description',
  'price_additional_info',
  'min_quantity_alert',
  'available_start_date',
  'available_end_date',
  'leadtime_to_ship',
  'logistic_class',
  'min_order_quantity',
  'max_order_quantity',
  'package_quantity',
  'discount',
  'allow_quote_requests',
  'product_tax_code',
  'favorite_rank',
  'channels',
  'additional_fields',
  'prices',
] as const;

const offerChange = z
  .object({
    offer_id: offerIdArg,
    price: z.number().positive().max(1_000_000_000).optional().describe('New price.'),
    quantity: z.number().int().min(0).max(1_000_000_000).optional().describe('New stock quantity.'),
    state_code: z
      .string()
      .regex(/^[A-Za-z0-9_.:-]{1,100}$/, 'state code: letters, digits, - _ . : only')
      .optional()
      .describe('New offer state code (list_reference_data kind offer_states).'),
  })
  .refine((o) => o.price !== undefined || o.quantity !== undefined || o.state_code !== undefined, {
    message: 'each offer needs at least one of price, quantity, state_code',
  });

const input = z.object({
  connection: connectionArg,
  offers: z
    .array(offerChange)
    .min(1)
    .max(MAX_OFFERS_PER_CALL)
    .describe(
      `1 to ${MAX_OFFERS_PER_CALL} offers, each by offer_id with the new price, quantity and/or state_code.`,
    ),
  approval_id: approvalIdArg,
});

const pct = (before: number, after: number): number =>
  before === 0 ? (after === 0 ? 0 : Number.POSITIVE_INFINITY) : (Math.abs(after - before) / before) * 100;

function cannotRebuild(id: number, what: string): MbError {
  return new MbError(
    ErrorCode.InputInvalid,
    `Offer ${id} cannot be updated safely: Mirakl's read did not return ${what}, which OF24 needs; nothing was sent.`,
    {
      hint: 'OF24 replaces the whole offer, so the update is refused rather than risk resetting fields. Change this offer in the Mirakl back office.',
    },
  );
}

export const updateOffers: ToolDefinition = defineWriteTool({
  name: 'update_offers',
  title: 'Update offer price, quantity or state',
  description: `${EXPERIMENTAL_PREFIX} Change the price, stock or state of up to ${MAX_OFFERS_PER_CALL} of the shop's offers by offer_id (Mirakl OF24, seller only; never deletes). Each offer is read first and its known fields sent back; other fields may be reset. A large price change or a quantity set to 0 needs its own confirmation. Asynchronous: get_import_status (kind offers) tracks it. ${APPROVAL_SENTENCE} Cold call: up to ${MAX_OFFERS_PER_CALL + 1} Mirakl requests.`,
  kind: 'write',
  shopScope: 'check',
  roles: ROLES,
  cost: MAX_OFFERS_PER_CALL + 1,
  inputSchema: input,
  write: {
    experimental: true,
    planCost: MAX_OFFERS_PER_CALL,
    readBackCost: 0,
    plan: async (args, ctx): Promise<WritePlan> => {
      const conn = resolveConnection(ctx, args, ROLES);
      const ids = args.offers.map((o) => o.offer_id);
      if (new Set(ids).size !== ids.length) {
        throw new MbError(ErrorCode.InputInvalid, 'An offer appears twice in offers; nothing was sent.', {
          hint: 'Give each offer_id once, with all its changes together.',
        });
      }
      const threshold = ctx.writes?.priceChangePct ?? DEFAULT_PRICE_CHANGE_PCT;
      const changes: PreviewChange[] = [];
      const confirmations: WriteConfirmation[] = [];
      const body: Array<Record<string, unknown>> = [];
      for (const [i, change] of args.offers.entries()) {
        const id = change.offer_id;
        let data: unknown;
        try {
          ({ data } = await callMirakl(ctx, conn, OFFER, { path: { offer: id } }));
        } catch (error) {
          if (isMbError(error) && error.code === ErrorCode.NotFound) {
            assertShopGranted(conn, undefined, 'offer');
            throw new MbError(ErrorCode.NotFound, `Offer ${id} was not found on connection "${conn.name}".`, {
              hint: 'Check the offer id (list_offers shows the shop offers); nothing was sent.',
            });
          }
          throw error;
        }
        const o = obj(data);
        assertShopGranted(conn, num(o['shop_id']), 'offer');
        const shopSku = str(o['shop_sku']) ?? str(o['sku']);
        const productId = str(o['product_sku']) ?? str(o['product_id']);
        // The base price only: an applicable (discounted, volume, channel) price sent back would change the base price.
        const oldPrice = num(o['price']);
        const oldQuantity = num(o['quantity']);
        const oldState = str(o['state_code']);
        if (shopSku === undefined) throw cannotRebuild(id, 'the offer SKU');
        if (productId === undefined) throw cannotRebuild(id, 'the product reference');
        if (oldPrice === undefined) throw cannotRebuild(id, 'the price');
        if (oldQuantity === undefined) throw cannotRebuild(id, 'the quantity');
        if (oldState === undefined) throw cannotRebuild(id, 'the state');
        const price = change.price ?? oldPrice;
        const quantity = change.quantity ?? oldQuantity;
        const state = change.state_code ?? oldState;
        if (price === oldPrice && quantity === oldQuantity && state === oldState) {
          throw new MbError(
            ErrorCode.InputInvalid,
            `Offer ${id} already has these values; nothing to change.`,
            {
              hint: 'Leave the offer out, or give a different price, quantity or state_code.',
            },
          );
        }
        const copied = Object.fromEntries(
          COPIED_FIELDS.filter((f) => o[f] !== undefined).map((f) => [f, o[f]]),
        );
        body.push({
          ...copied,
          shop_sku: shopSku,
          product_id: productId,
          product_id_type: str(o['product_id_type']) ?? 'MIRAKL_PRODUCT_SKU',
          price,
          quantity,
          state_code: state,
          update_delete: 'update',
        });
        changes.push({ label: `Offer ${id} SKU`, before: shopSku });
        if (price !== oldPrice) {
          const p = pct(oldPrice, price);
          const shown = Number.isFinite(p) ? `${price > oldPrice ? '+' : '-'}${p.toFixed(1)} %` : 'from 0';
          changes.push({ label: `Offer ${id} price (${shown})`, before: oldPrice, after: price });
          if (p > threshold)
            confirmations.push({
              key: `confirm_price_${i + 1}`,
              title: `Confirm the price of offer ${id} changes by ${Number.isFinite(p) ? `${p.toFixed(1)} %` : 'more than the limit (from 0)'}`,
            });
        }
        if (quantity !== oldQuantity) {
          changes.push({ label: `Offer ${id} quantity`, before: oldQuantity, after: quantity });
          if (quantity === 0)
            confirmations.push({
              key: `confirm_zero_quantity_${i + 1}`,
              title: `Confirm the stock of offer ${id} goes to 0 (the offer sells out)`,
            });
        }
        if (state !== oldState) changes.push({ label: `Offer ${id} state`, before: oldState, after: state });
      }
      return {
        connection: conn,
        operation: UPDATE_OFFERS,
        request: { body: { kind: 'json', value: { offers: body } } },
        summary: `Update ${body.length} offer(s) (${ids.join(', ')}) (connection "${conn.name}").`,
        changes,
        confirmations,
        notes: [
          'Experimental: OF24 replaces the whole offer. Each offer was read and its known fields sent back, but any other field (including ones the read does not return) may be reset by Mirakl; check the offers afterwards.',
          'Mirakl processes the update asynchronously and may still reject lines: the import id comes back after sending, and get_import_status (kind offers) shows the result.',
        ],
        targets: ids.map(String),
      };
    },
    result: () => ({
      notes: [
        'Accepted by Mirakl for processing, not yet applied: check the import with get_import_status (kind offers) using the import id shown, then read the offers.',
      ],
    }),
    // No request: shows the import id OF24 answered (an upstream value, so inside the envelope like the other rows).
    readBack: async (_plan, response) => {
      const importId = obj(response)['import_id'];
      return typeof importId === 'number' || typeof importId === 'string'
        ? [{ label: 'Offer import id', after: String(importId) }]
        : [];
    },
  },
});
