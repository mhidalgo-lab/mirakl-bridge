// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from '../tool.ts';
import { listAccountingDocuments } from './accounting/list-accounting-documents.ts';
import { listHierarchies, listProductAttributes, listValueLists } from './catalog/catalog-model.ts';
import { listReferenceData } from './catalog/list-reference-data.ts';
import { whoami } from './core/whoami.ts';
import { diagnoseOrder } from './diagnostics/diagnose-order.ts';
import { getImportStatus, listProductImports } from './imports/imports.ts';
import { getThread, listThreads } from './messages/threads.ts';
import { getOffer } from './offers/get-offer.ts';
import { getProductOffers } from './offers/get-product-offers.ts';
import { listOffers } from './offers/list-offers.ts';
import { getOrder } from './orders/get-order.ts';
import { listReturns } from './orders/list-returns.ts';
import { listShipments } from './orders/list-shipments.ts';
import { searchOrders } from './orders/search-orders.ts';
import { reportImportTriage } from './reports/import-triage.ts';
import { reportOrdersAtRisk } from './reports/orders-at-risk.ts';
import { reportShopHealth } from './reports/shop-health.ts';
import { reportWhatChanged } from './reports/what-changed.ts';
import { getShop } from './shops/get-shop.ts';
import { listShops } from './shops/list-shops.ts';
import { confirmOrderShipment } from './writes/confirm-order-shipment.ts';
import { decideOrderLines } from './writes/decide-order-lines.ts';
import { closeOrderIncident, openOrderIncident } from './writes/incidents.ts';
import { replyToThread } from './writes/reply-to-thread.ts';
import { updateOffers } from './writes/update-offers.ts';
import { updateOrderTracking } from './writes/update-order-tracking.ts';

/** Every tool this release ships, in catalogue order. */
export const CORE_TOOLS: readonly ToolDefinition[] = Object.freeze([
  whoami,
  searchOrders,
  getOrder,
  listShipments,
  listReturns,
  diagnoseOrder,
  listShops,
  getShop,
  getProductOffers,
  getOffer,
  listOffers,
  listHierarchies,
  listProductAttributes,
  listValueLists,
  listReferenceData,
  listProductImports,
  getImportStatus,
  listThreads,
  getThread,
  listAccountingDocuments,
  reportShopHealth,
  reportImportTriage,
  reportOrdersAtRisk,
  reportWhatChanged,
  // Writes (ADR-0024): served only when every write switch is on.
  confirmOrderShipment,
  replyToThread,
  openOrderIncident,
  closeOrderIncident,
  updateOffers,
  decideOrderLines,
  updateOrderTracking,
] as unknown as ToolDefinition[]);

/** The read tools: everything a server offers while writes are off. */
export const READ_TOOLS: readonly ToolDefinition[] = Object.freeze(
  CORE_TOOLS.filter((t) => t.kind === 'read'),
);

/** The write tools (ADR-0024): offered only when every write switch is on. */
export const WRITE_TOOLS: readonly ToolDefinition[] = Object.freeze(
  CORE_TOOLS.filter((t) => t.kind !== 'read'),
);
