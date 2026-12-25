// SPDX-License-Identifier: Apache-2.0
// Worst-case marketplace for the composite tools (P9-03): every list answers a full page and says more exists, error
// reports are longer than what is read, and (optionally) every URL is answered 429 once before it succeeds. It wraps
// FakeMirakl, which still records every request and checks the credential. Also measures request chains.
import { FakeMirakl } from './fake-mirakl.ts';
import { FAKE_API_BASE, ORDERS } from './marketplace.ts';

export const PAGE_ROWS = 100;
export const MORE_TOTAL = 500;
/** Lines of each error report: more than the report reads. */
export const REPORT_LINES = 600;

export interface WorstCaseOptions {
  /** The time the dates of the rows are relative to. */
  readonly now: number;
  /** false: answer as FakeMirakl does, only record the requests. */
  readonly pages?: boolean;
  /** The latency to start with; see {@link WorstCaseMirakl.latencyMs}. */
  readonly latencyMs?: number;
  /** Answer 429 (`Retry-After: 0`) to the first attempt of every URL. */
  readonly rateLimit?: boolean;
  /** Answer this status to every request whose path (without /api) matches. */
  readonly fail?: { readonly path: RegExp; readonly status: number };
}

const HOUR = 3_600_000;
const pad = (i: number): string => String(i).padStart(3, '0');
/** Shop 2001 is the seller credential's own; the rest follow. */
const worstShopId = (i: number): number => 2001 + i;
export const worstShopName = (i: number): string => `Harbor Lane Stall ${pad(i)}`;

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const text = (body: string): Response => new Response(body, { headers: { 'content-type': 'text/csv' } });
const rows = <T>(row: (i: number) => T, n = PAGE_ROWS): T[] => Array.from({ length: n }, (_, i) => row(i));

export class WorstCaseMirakl {
  readonly fake: FakeMirakl;
  /** API requests in the order sent, each with the ticks at which it started and ended. */
  readonly spans: Array<{ url: string; path: string; status: number; start: number; end: number }> = [];
  /** Milliseconds each answer takes, so that requests sent side by side overlap. */
  latencyMs: number;
  readonly #options: WorstCaseOptions;
  readonly #limited = new Set<string>();
  #tick = 0;

  constructor(options: WorstCaseOptions, fake: FakeMirakl = new FakeMirakl()) {
    this.#options = options;
    this.latencyMs = options.latencyMs ?? 0;
    this.fake = fake;
  }

  /** Distinct URLs asked for: the requests of a call without its retries. */
  get distinct(): number {
    return new Set(this.spans.map((s) => s.url)).size;
  }

  /** The longest chain of requests of which each started after the one before it had ended. */
  get depth(): number {
    const depths: number[] = [];
    for (const [i, s] of this.spans.entries())
      depths[i] =
        1 +
        Math.max(
          0,
          ...this.spans.slice(0, i).flatMap((p, j) => (p.end < s.start ? [depths[j] as number] : [])),
        );
    return Math.max(0, ...depths);
  }

  reset(): void {
    this.spans.length = 0;
    this.#limited.clear();
  }

  readonly fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const real = await this.fake.fetch(input, init);
    if (!input.startsWith(FAKE_API_BASE)) return real;
    const url = new URL(input);
    const path = url.pathname.replace(/^\/api/, '');
    const span = { url: input, path, status: 0, start: ++this.#tick, end: Number.POSITIVE_INFINITY };
    this.spans.push(span);
    if (this.latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    const answer = this.#answer(input, path, url.searchParams, init, real);
    span.status = answer.status;
    span.end = ++this.#tick;
    return answer;
  };

  #answer(input: string, path: string, q: URLSearchParams, init: RequestInit, real: Response): Response {
    if ((init.method ?? 'GET') !== 'GET' || real.status === 401) return real;
    const { fail, rateLimit } = this.#options;
    if (fail?.path.test(path))
      return new Response('{}', { status: fail.status, headers: { 'retry-after': '0' } });
    if (rateLimit === true && !this.#limited.has(input)) {
      this.#limited.add(input);
      return new Response('slow down', { status: 429, headers: { 'retry-after': '0' } });
    }
    return (this.#options.pages === false ? undefined : this.#page(path, q)) ?? real;
  }

  #page(path: string, q: URLSearchParams): Response | undefined {
    const offer = /^\/offers\/(\d+)$/.exec(path)?.[1];
    if (offer !== undefined)
      return json({
        offer_id: Number(offer),
        shop_id: 2001,
        shop_sku: `S-${offer}`,
        product_sku: `PRD-${offer}`,
        price: 10,
        quantity: 3,
        state_code: '11',
      });
    const now = this.#options.now;
    const at = (hours: number): string => new Date(now + hours * HOUR).toISOString();
    const offset = Number(q.get('offset') ?? 0);
    const asked = (name: string): string[] | undefined => q.get(name)?.split(',');
    if (path === '/shops') {
      const ids = asked('shop_ids')?.map(Number);
      const shop = (i: number) => ({
        shop_id: worstShopId(i),
        shop_name: worstShopName(i),
        shop_state: i % 10 === 9 ? 'SUSPENDED' : 'OPEN',
        offers_count: 40 + i,
        last_updated_date: at(-2),
      });
      const found =
        ids === undefined
          ? rows((i) => shop(offset + i))
          : ids.filter((id) => id >= 2001 && id < 2001 + MORE_TOTAL).map((id) => shop(id - 2001));
      return json({ shops: found, total_count: ids === undefined ? MORE_TOTAL : found.length });
    }
    if (path === '/orders') {
      const first = Number(q.get('offset') ?? 0);
      const template = ORDERS[0] as Record<string, unknown>;
      const ids = asked('order_ids');
      const commercial = asked('commercial_ids');
      const states = asked('order_state_codes') ?? ['SHIPPING'];
      const shops = asked('shop_ids')?.map(Number);
      const found = rows(
        (i) => ({
          ...template,
          order_id: ids?.[0] ?? `ORD-${5000 + first + i}-A`,
          commercial_id: commercial?.[0] ?? `ORD-${5000 + first + i}`,
          shop_id: shops?.[i % shops.length] ?? worstShopId(i % PAGE_ROWS),
          shop_name: worstShopName(i),
          order_state: states[i % states.length],
          created_date: at(-90),
          last_updated_date: at(-3),
          shipping_deadline: at(i % 2 === 0 ? -5 : 5),
          has_incident: q.get('has_incident') === 'true' || i % 5 === 0,
        }),
        ids === undefined ? PAGE_ROWS : ids.length,
      );
      return json({ orders: found, total_count: ids === undefined ? MORE_TOTAL : found.length });
    }
    if (path === '/products/imports')
      return json({
        product_import_trackings: rows((i) => ({
          import_id: 6000 + i,
          shop_id: Number(q.get('shop_id') ?? worstShopId(i % 8)),
          import_status: 'FAILED',
          date_created: at(-i - 1),
          has_error_report: true,
          transform_lines_in_error: REPORT_LINES,
        })),
        total_count: MORE_TOTAL,
      });
    if (path === '/offers/imports' || path === '/offers/pricing/imports')
      return json({
        data: rows((i) => ({
          import_id: path === '/offers/imports' ? 7000 + i : `pri-${7000 + i}`,
          shop_id: Number(q.get('shop_id') ?? worstShopId(i % 8)),
          status: 'FAILED',
          date_created: at(-i - 1.5),
          has_error_report: true,
          lines_in_error: REPORT_LINES,
        })),
        next_page_token: 'more',
      });
    if (path.endsWith('/error_report'))
      return text(
        `sku;error-message\n${rows(
          (i) =>
            `SKU-${i};The attribute ${String.fromCharCode(65 + (i % 26))}${'x'.repeat(i % 40)} is required`,
          REPORT_LINES,
        ).join('\n')}\n`,
      );
    if (path === '/offers/export')
      return text(
        `offer-id;product-sku;sku;shop-id;shop-name;price;quantity;active;last-updated-date\n${rows(
          (i) =>
            `${8000 + i};PRD-${i};S-${i};${worstShopId(i % 8)};${worstShopName(i % 8)};10;3;true;${at(-4)}`,
          MORE_TOTAL,
        ).join('\n')}\n`,
      );
    if (path === '/inbox/threads')
      return json({
        data: rows((i) => ({ id: `thread-${i}`, date_updated: at(-6), topic: { value: 'Delivery' } })),
        next_page_token: 'more',
      });
    if (path === '/shipments')
      return json({
        data: rows((i) => ({
          id: `shipment-${i}`,
          order_id: q.getAll('order_id')[0],
          status: 'SHIPPED',
          shipment_lines: [],
        })),
        next_page_token: 'more',
      });
    return undefined;
  }
}
