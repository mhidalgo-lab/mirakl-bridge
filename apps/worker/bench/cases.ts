// SPDX-License-Identifier: Apache-2.0
// The tool calls of the Worker benchmark (P3-09): every tool once, with arguments the fake marketplace of the core
// harness answers. Shared by the CI bench (scripts/bench-worker.ts) and the staging bench (apps/worker/bench/entry.ts).

export interface BenchCase {
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  /** Its name in the results, when a tool has several cases; default: the tool. */
  readonly name?: string;
  /** Measured with nothing cached from the call before (P9-03). */
  readonly cold?: boolean;
}

/** `now` is the clock of the server under test: date arguments are relative to it. */
export function benchCases(now: number = Date.now()): BenchCase[] {
  const recent = (days: number): string => new Date(now - days * 86_400_000).toISOString().slice(0, 10);
  return [
    { tool: 'whoami', args: {} },
    { tool: 'search_orders', args: { limit: 20 } },
    { tool: 'get_order', args: { order_id: 'ORD-1001-A' } },
    { tool: 'diagnose_order', args: { order_id: 'ORD-1001-A' } },
    { tool: 'list_shipments', args: { order_id: 'ORD-1001-A' } },
    { tool: 'list_returns', args: {} },
    { tool: 'list_offers', args: { updated_from: recent(7) } },
    { tool: 'get_offer', args: { offer_id: 3001 } },
    { tool: 'get_product_offers', args: { product_skus: ['PRD-TENT-2P'] } },
    { tool: 'list_shops', args: {} },
    { tool: 'get_shop', args: { shop_id: 2001 } },
    { tool: 'list_hierarchies', args: {} },
    { tool: 'list_product_attributes', args: {} },
    { tool: 'list_value_lists', args: {} },
    { tool: 'list_reference_data', args: { kind: 'reasons' } },
    { tool: 'list_product_imports', args: { kind: 'products' } },
    { tool: 'get_import_status', args: { kind: 'products', import_id: 5001 } },
    { tool: 'list_threads', args: {} },
    { tool: 'get_thread', args: { thread_id: 'a1f0c3e2-0001-4b7a-9c11-000000000001' } },
    { tool: 'report_shop_health', args: { shop_id: 2001 } },
    { tool: 'report_orders_at_risk', args: {} },
    { tool: 'report_import_triage', args: {} },
    { tool: 'report_what_changed', args: { updated_from: recent(3) } },
  ];
}

/**
 * The worst case of every composite (P9-03), answered by the worst-case marketplace of the core harness: full pages,
 * more behind them, every optional read, nothing cached. `now` is that marketplace's clock.
 */
export function worstCases(now: number): BenchCase[] {
  const updatedFrom = new Date(now - 3 * 86_400_000).toISOString().slice(0, 10);
  const worst = (tool: string, args: BenchCase['args'], label = 'worst'): BenchCase => ({
    tool,
    args,
    name: `${tool} (${label})`,
    cold: true,
  });
  return [
    worst('diagnose_order', { commercial_id: 'ORD-5000' }),
    worst('get_order', { order_id: 'ORD-1001-A', include_documents: true, include_returns: true }),
    worst('report_shop_health', { shop_name: 'Harbor Lane Stall 150' }, 'worst, by name'),
    worst('report_shop_health', { limit: 20 }, 'worst, ranking'),
    worst('report_orders_at_risk', { limit: 100 }),
    worst('report_import_triage', { limit: 5 }),
    worst('report_what_changed', { updated_from: updatedFrom, limit: 100 }),
  ];
}
