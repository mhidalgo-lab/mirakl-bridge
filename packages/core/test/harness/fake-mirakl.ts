// SPDX-License-Identifier: Apache-2.0
// An in-memory stand-in for a Mirakl instance and its authentication server. It answers the operations this server
// sends over the synthetic marketplace, with the behaviours the tools rely on: operator versus seller credentials
// (a seller only sees its own shop), offset paging with total_count, seek paging with page tokens, and import error
// reports. It is not Mirakl: it covers what the tests need and checks parameters it would otherwise ignore.
import {
  ADDITIONAL_FIELDS,
  ATTRIBUTES,
  DOCUMENT_TYPES,
  ERROR_REPORT,
  FAKE_ACCESS_TOKEN,
  FAKE_API_BASE,
  FAKE_CLIENT_ID,
  FAKE_CLIENT_SECRET,
  FAKE_OPERATOR_KEY,
  FAKE_SELLER_KEY,
  FAKE_TOKEN_URL,
  HIERARCHIES,
  INVOICES,
  OFFER_ERROR_REPORT,
  OFFER_IMPORTS,
  OFFERS,
  OFFERS_EXPORT_HEADER,
  OFFERS_EXPORT_ROWS,
  ORDER_DOCUMENTS,
  ORDERS,
  PRICE_ERROR_REPORT,
  PRICE_IMPORTS,
  PRODUCT_IMPORTS,
  REASONS,
  RETURNS,
  SHIPMENTS,
  SHOP_DOCUMENTS,
  SHOP_PRIVATE_FIELDS,
  SHOPS,
  STOCK_ERROR_REPORT,
  STOCK_IMPORTS,
  THREADS,
  TRANSFORMATION_ERROR_REPORT,
  VALUE_LISTS,
} from './marketplace.ts';

export interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly headers: Record<string, string>;
  readonly body: string;
}

export interface FakeOptions {
  /** Respond with this HTTP status to every API request (for error tests). */
  readonly status?: number;
  /** Respond with this many 503s before answering normally. */
  readonly failFirst?: number;
  readonly retryAfter?: string;
  /** Text injected into every upstream text field (hostile-upstream tests). */
  readonly poison?: string;
  /** Paths answered with 404, e.g. "/shipments" on an instance without multi-shipment. */
  readonly missing?: readonly string[];
  /** Token lifetime the authentication server reports, in seconds. */
  readonly tokenExpiresIn?: number;
  /** An empty marketplace: every list answers with no rows (totals 0, no next page); single lookups still work. */
  readonly empty?: boolean;
  /**
   * The shape of the OF51 export: `plain` (default), `renamed` (other plausible header names, comma decimals, a
   * whitespace-only line and a price with a thousands separator), `no-shop` (no shop columns at all).
   */
  readonly exportStyle?: 'plain' | 'renamed' | 'no-shop';
  /**
   * Answer every write (PUT/POST) with this HTTP status instead of applying it (write outcome tests: 400 refused,
   * 504 unknown).
   */
  readonly writeStatus?: number;
}

const INVOICE_TYPES = ['AUTO_INVOICE', 'AUTO_INVOICE_V2', 'MANUAL_INVOICE', 'MANUAL_CREDIT'];

type Who = { role: 'operator' } | { role: 'seller'; shopId: number } | undefined;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const csv = (list: string | null): string[] | undefined =>
  list === null || list === '' ? undefined : list.split(',').map((s) => s.trim());

/** A write the fake applied: method, path (without /api), query and the parsed JSON body (or multipart part). */
export interface AppliedWrite {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: unknown;
}

type Mutable = Record<string, unknown>;

export class FakeMirakl {
  readonly requests: RecordedRequest[] = [];
  /** Writes answered with success, in order (ADR-0024 tests). */
  readonly writes: AppliedWrite[] = [];
  /** Orders as changed by writes; starts as a deep copy of the marketplace's orders. */
  readonly #orders: Mutable[] = structuredClone(ORDERS) as Mutable[];
  /** Threads and offers as changed by writes (M12, OF24). */
  readonly #threads: Mutable[] = structuredClone(THREADS) as Mutable[];
  readonly #offers: Mutable[] = structuredClone(OFFERS) as Mutable[];
  #nextImportId = 9001;
  #nextMessage = 1;
  readonly #opts: FakeOptions;
  #failures = 0;
  tokenExchanges = 0;

  constructor(options: FakeOptions = {}) {
    this.#opts = options;
  }

  /** Changes an order's state as if someone acted elsewhere (write tests: the state moved after an approval). */
  setOrderState(orderId: string, state: string): void {
    const o = this.#orders.find((x) => x['order_id'] === orderId);
    if (o === undefined) throw new Error(`no order ${orderId}`);
    o['order_state'] = state;
  }

  /** Sets an offer's base price (write tests: the marketplace moves between approval and send). */
  setOfferPrice(offerId: number, price: number): void {
    const o = this.#offers.find((x) => x['offer_id'] === offerId);
    if (o === undefined) throw new Error(`no offer ${offerId}`);
    o['price'] = price;
  }

  /** Adds a line to an order (write tests that need an order with several lines). */
  addOrderLine(orderId: string, lineId: string, state: string, title = 'Ceramic table lamp'): void {
    const o = this.#orders.find((x) => x['order_id'] === orderId);
    if (o === undefined) throw new Error(`no order ${orderId}`);
    (o['order_lines'] as Mutable[]).push({
      order_line_id: lineId,
      order_line_state: state,
      product_sku: 'PRD-LAMP-01',
      offer_sku: 'PRD-LAMP-01-S',
      offer_id: 3101,
      product_title: title,
      quantity: 1,
      price: 45,
      refunds: [],
      cancelations: [],
    });
  }

  /** API requests only (not token exchanges). */
  get apiRequests(): RecordedRequest[] {
    return this.requests.filter((r) => r.url.startsWith(FAKE_API_BASE));
  }

  #poison<T>(rows: readonly T[]): T[] {
    const p = this.#opts.poison;
    if (p === undefined) return [...rows];
    const visit = (v: unknown, key = ''): unknown => {
      if (
        typeof v === 'string' &&
        /(title|name|label|description|message|reason_status|body|value|information|company|tracking)$/.test(
          key,
        )
      )
        return `${v} ${p}`;
      if (Array.isArray(v)) return v.map((x) => visit(x, key));
      if (v !== null && typeof v === 'object')
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, visit(x, k)]));
      return v;
    };
    return rows.map((r) => visit(r) as T);
  }

  /** A `fetch` implementation. */
  readonly fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const url = new URL(input);
    const body =
      typeof init.body === 'string'
        ? init.body
        : init.body instanceof URLSearchParams
          ? init.body.toString()
          : '';
    const path = url.pathname.replace(/^\/api/, '');
    this.requests.push({
      method: init.method ?? 'GET',
      url: input,
      path,
      query: url.searchParams,
      headers,
      body,
    });

    if (input === FAKE_TOKEN_URL) return this.#token(body);
    if (!input.startsWith(FAKE_API_BASE)) return json({ message: 'unknown host' }, 404);
    const method = init.method ?? 'GET';
    if (method !== 'GET' && method !== 'PUT' && method !== 'POST')
      return json({ message: 'Method not allowed' }, 405);
    if (this.#opts.status !== undefined) return json({ message: 'forced status' }, this.#opts.status);
    if ((this.#opts.failFirst ?? 0) > this.#failures) {
      this.#failures++;
      return new Response('unavailable', {
        status: 503,
        headers: this.#opts.retryAfter ? { 'retry-after': this.#opts.retryAfter } : {},
      });
    }
    if (path === '/version') return json({ version: '3.250.0' });
    const who = this.#who(headers['authorization']);
    if (who === undefined) return json({ status: 401, message: 'Unauthorized' }, 401);
    if (this.#opts.missing?.includes(path)) return json({ status: 404, message: 'Not found' }, 404);
    if (method !== 'GET') {
      if (this.#opts.writeStatus !== undefined)
        return json(
          { status: this.#opts.writeStatus, message: 'forced write status' },
          this.#opts.writeStatus,
        );
      let parsed: unknown = null;
      try {
        parsed = await this.#writeBody(init.body);
      } catch {
        return json({ status: 400, message: 'Unreadable body' }, 400);
      }
      const answer = this.#write(method, path, url.searchParams, parsed, who);
      if (answer.ok) this.writes.push({ method, path, query: url.searchParams, body: parsed });
      return answer;
    }
    const response = this.#route(path, url.searchParams, who);
    return this.#opts.empty === true ? this.#emptied(path, response) : response;
  };

  /** The same answer with its lists emptied (the "empty marketplace" option). */
  async #emptied(path: string, response: Response): Promise<Response> {
    if (!response.ok || path === '/version' || path === '/account') return response;
    const type = response.headers.get('content-type') ?? '';
    if (type.startsWith('text/csv') && path === '/offers/export')
      return new Response(OFFERS_EXPORT_HEADER, { status: 200, headers: { 'content-type': 'text/csv' } });
    if (!type.includes('json')) return response;
    const body: unknown = await response.json();
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return json(body);
    const blank = Object.fromEntries(
      Object.entries(body).flatMap(([k, v]): Array<[string, unknown]> => {
        if (Array.isArray(v)) return [[k, []]];
        if (k === 'next_page_token') return [];
        if (/total_count$/.test(k)) return [[k, 0]];
        return [[k, v]];
      }),
    );
    return json(blank);
  }

  #token(body: string): Response {
    this.tokenExchanges++;
    const form = new URLSearchParams(body);
    if (
      form.get('grant_type') !== 'client_credentials' ||
      form.get('client_id') !== FAKE_CLIENT_ID ||
      form.get('client_secret') !== FAKE_CLIENT_SECRET
    )
      return json({ error: 'invalid_client' }, 401);
    return json({
      access_token: FAKE_ACCESS_TOKEN,
      token_type: 'Bearer',
      expires_in: this.#opts.tokenExpiresIn ?? 3599,
    });
  }

  #who(auth: string | undefined): Who {
    if (auth === `Bearer ${FAKE_OPERATOR_KEY}` || auth === `Bearer ${FAKE_ACCESS_TOKEN}`)
      return { role: 'operator' };
    if (auth === FAKE_SELLER_KEY) return { role: 'seller', shopId: 2001 };
    return undefined;
  }

  /** A write body: JSON text, or the single JSON part of a multipart form; null when there is none. */
  async #writeBody(body: RequestInit['body']): Promise<unknown> {
    if (body === undefined || body === null) return null;
    if (typeof body === 'string') return body === '' ? null : JSON.parse(body);
    if (body instanceof FormData) {
      const parts: Record<string, unknown> = {};
      for (const [name, value] of body.entries())
        parts[name] = JSON.parse(typeof value === 'string' ? value : await value.text());
      return parts;
    }
    throw new Error('unsupported body');
  }

  /** The current (possibly written) order the caller may see, or undefined. */
  #order(id: string, who: NonNullable<Who>): Mutable | undefined {
    const o = this.#orders.find((x) => x['order_id'] === id);
    if (o === undefined) return undefined;
    return who.role === 'operator' || o['shop_id'] === who.shopId ? o : undefined;
  }

  /**
   * Write operations (ADR-0024). Each case checks what Mirakl would refuse (unknown order, wrong state) and applies the
   * change to the fake's state. Cases not written yet answer 501.
   */
  #write(method: string, path: string, q: URLSearchParams, body: unknown, who: NonNullable<Who>): Response {
    const bad = (message: string) => json({ status: 400, message }, 400);
    const notFound = () => json({ status: 404, message: 'Order not found' }, 404);
    void q;
    // ---- OR24: confirm shipment ----
    let m = /^\/orders\/([^/]+)\/ship$/.exec(path);
    if (m !== null && method === 'PUT') {
      const o = this.#order(decodeURIComponent(m[1] ?? ''), who);
      if (o === undefined) return notFound();
      if (body !== null) return bad('OR24 takes no body');
      if (o['order_state'] !== 'SHIPPING')
        return bad(`Order is in state ${String(o['order_state'])}, not SHIPPING`);
      o['order_state'] = 'SHIPPED';
      return new Response(null, { status: 204 });
    }
    // ---- OR21: accept or refuse order lines ----
    m = /^\/orders\/([^/]+)\/accept$/.exec(path);
    if (m !== null && method === 'PUT') {
      const o = this.#order(decodeURIComponent(m[1] ?? ''), who);
      if (o === undefined) return notFound();
      const b = body as { order_lines?: unknown } | null;
      if (b === null || typeof b !== 'object' || Object.keys(b).some((k) => k !== 'order_lines'))
        return bad('OR21 takes {order_lines: [{id, accepted}]}');
      if (!Array.isArray(b.order_lines)) return bad('order_lines must be an array');
      const decided = new Map<string, boolean>();
      for (const d of b.order_lines as Array<Record<string, unknown>>) {
        if (
          d === null ||
          typeof d !== 'object' ||
          Object.keys(d).some((k) => k !== 'id' && k !== 'accepted') ||
          typeof d['id'] !== 'string' ||
          typeof d['accepted'] !== 'boolean'
        )
          return bad('each order line decision is {id: string, accepted: boolean}');
        if (decided.has(d['id'])) return bad(`Order line ${d['id']} is decided twice`);
        decided.set(d['id'], d['accepted']);
      }
      if (o['order_state'] !== 'WAITING_ACCEPTANCE')
        return bad(`Order is in state ${String(o['order_state'])}, not WAITING_ACCEPTANCE`);
      const lines = o['order_lines'] as Mutable[];
      const known = new Set(lines.map((l) => String(l['order_line_id'])));
      for (const id of decided.keys()) if (!known.has(id)) return bad(`Order line ${id} does not exist`);
      if (lines.some((l) => !decided.has(String(l['order_line_id']))))
        return json(
          {
            status: 400,
            code: 'ORDER_LINE_ACCEPTANCE_DECISION_MISSING',
            message: 'A decision is missing for at least one order line',
          },
          400,
        );
      for (const l of lines)
        l['order_line_state'] = decided.get(String(l['order_line_id'])) === true ? 'SHIPPING' : 'REFUSED';
      o['order_state'] = [...decided.values()].some(Boolean) ? 'SHIPPING' : 'REFUSED';
      return new Response(null, { status: 204 });
    }
    // ---- OR23: update tracking ----
    m = /^\/orders\/([^/]+)\/tracking$/.exec(path);
    if (m !== null && method === 'PUT') {
      const o = this.#order(decodeURIComponent(m[1] ?? ''), who);
      if (o === undefined) return notFound();
      const b = body as Record<string, unknown> | null;
      const allowed = ['carrier_code', 'carrier_name', 'carrier_url', 'tracking_number'];
      if (b === null || typeof b !== 'object' || Object.keys(b).some((k) => !allowed.includes(k)))
        return bad('OR23 takes {carrier_code | carrier_name [, carrier_url], tracking_number}');
      if (Object.values(b).some((v) => typeof v !== 'string' || v === ''))
        return bad('every OR23 field is a non-empty string');
      if ((b['carrier_code'] === undefined) === (b['carrier_name'] === undefined))
        return bad('Give carrier_code or carrier_name, not both and not neither');
      if (b['carrier_code'] !== undefined && b['carrier_url'] !== undefined)
        return bad('carrier_url goes with carrier_name');
      if (b['tracking_number'] === undefined) return bad('tracking_number is required');
      if (o['order_state'] !== 'SHIPPING' && o['order_state'] !== 'SHIPPED')
        return bad(`Order is in state ${String(o['order_state'])}, tracking cannot be set`);
      o['shipping_carrier_code'] = b['carrier_code'];
      o['shipping_company'] = b['carrier_name'];
      o['shipping_tracking_url'] = b['carrier_url'];
      o['shipping_tracking'] = b['tracking_number'];
      return new Response(null, { status: 204 });
    }
    // ---- M12: reply to a thread ----
    m = /^\/inbox\/threads\/([^/]+)\/message$/.exec(path);
    if (m !== null && method === 'POST') {
      const t = this.#threads.find(
        (x) =>
          x['id'] === decodeURIComponent(m?.[1] ?? '') &&
          (who.role === 'operator' || x['shop_id'] === who.shopId),
      );
      if (t === undefined) return json({ status: 404, message: 'Thread not found' }, 404);
      const parts = (body ?? {}) as Record<string, unknown>;
      if (Object.keys(parts).join() !== 'message_input')
        return bad('Only the message_input part is accepted');
      const input = parts['message_input'] as Record<string, unknown> | null;
      if (input === null || typeof input !== 'object') return bad('message_input must be an object');
      const unknown = Object.keys(input).filter((k) => !['body', 'to', 'topic'].includes(k));
      if (unknown.length > 0) return bad(`Unknown field ${unknown[0]} in message_input`);
      if (typeof input['body'] !== 'string' || input['body'].trim() === '') return bad('body is required');
      const to = input['to'];
      if (!Array.isArray(to) || to.length === 0) return bad('to must list at least one recipient');
      for (const r of to) {
        const rec = r as Record<string, unknown>;
        if (
          rec === null ||
          typeof rec !== 'object' ||
          !['OPERATOR', 'SHOP', 'CUSTOMER'].includes(String(rec['type']))
        )
          return bad('to[].type must be OPERATOR, SHOP or CUSTOMER');
      }
      const messages = t['messages'] as Mutable[];
      messages.push({
        id: `msg-new-${this.#nextMessage++}`,
        date_created: new Date(Date.parse('2026-12-01T10:00:00Z')).toISOString(),
        from: who.role === 'operator' ? { type: 'OPERATOR' } : { type: 'SHOP', id: String(who.shopId) },
        to,
        body: input['body'],
        attachments: [],
      });
      (t['metadata'] as Mutable)['total_count'] = messages.length;
      return json({ id: (messages[messages.length - 1] as Mutable)['id'] }, 201);
    }
    // ---- OR62 / OR63: open or close an incident ----
    m = /^\/orders\/([^/]+)\/lines\/([^/]+)\/(open|close)_incident$/.exec(path);
    if (m !== null && method === 'PUT') {
      const o = this.#order(decodeURIComponent(m[1] ?? ''), who);
      if (o === undefined) return notFound();
      const line = (o['order_lines'] as Mutable[]).find(
        (l) => l['order_line_id'] === decodeURIComponent(m?.[2] ?? ''),
      );
      if (line === undefined) return json({ status: 404, message: 'Order line not found' }, 404);
      const opening = m[3] === 'open';
      const input = body as Record<string, unknown> | null;
      if (input === null || typeof input !== 'object' || Object.keys(input).join() !== 'reason_code')
        return bad('The body must be {reason_code}');
      const type = opening ? 'INCIDENT_OPEN' : 'INCIDENT_CLOSE';
      if (!REASONS.some((r) => r['code'] === input['reason_code'] && r['type'] === type))
        return bad(`reason_code is not an ${type} reason`);
      const state = String(line['order_line_state']);
      if (
        opening
          ? ['INCIDENT_OPEN', 'SHIPPING', 'WAITING_ACCEPTANCE'].includes(state)
          : state !== 'INCIDENT_OPEN'
      )
        return bad(`Line is in state ${state}`);
      line['order_line_state'] = opening ? 'INCIDENT_OPEN' : 'INCIDENT_CLOSED';
      line['order_line_state_reason_code'] = input['reason_code'];
      return new Response(null, { status: 204 });
    }
    // ---- OF24: update offers (seller only; fields not sent are reset) ----
    if (path === '/offers' && method === 'POST') {
      if (who.role !== 'seller') return json({ status: 403, message: 'Forbidden: seller API' }, 403);
      const input = body as { offers?: unknown } | null;
      if (
        input === null ||
        typeof input !== 'object' ||
        Object.keys(input).join() !== 'offers' ||
        !Array.isArray(input.offers) ||
        input.offers.length === 0
      )
        return bad('The body must be {offers: [...]}');
      const optional = [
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
      ];
      const required = [
        'shop_sku',
        'product_id',
        'product_id_type',
        'price',
        'quantity',
        'state_code',
        'update_delete',
      ];
      const staged: Array<[Mutable, Mutable]> = [];
      for (const raw of input.offers) {
        const offer = raw as Mutable;
        if (offer === null || typeof offer !== 'object') return bad('Each offer must be an object');
        const extra = Object.keys(offer).filter((k) => !optional.includes(k) && !required.includes(k));
        if (extra.length > 0) return bad(`Unknown offer field ${extra[0]}`);
        const missing = required.filter((k) => offer[k] === undefined);
        if (missing.length > 0) return bad(`Missing offer field ${missing[0]}`);
        if (offer['update_delete'] !== 'update') return bad('update_delete must be "update"');
        if (typeof offer['price'] !== 'number' || offer['price'] <= 0)
          return bad('price must be a positive number');
        if (!Number.isInteger(offer['quantity']) || (offer['quantity'] as number) < 0)
          return bad('quantity must be a non-negative integer');
        if (typeof offer['state_code'] !== 'string') return bad('state_code must be a string');
        const stored = this.#offers.find(
          (x) => x['shop_sku'] === offer['shop_sku'] && x['shop_id'] === who.shopId,
        );
        if (stored === undefined) return bad(`Unknown offer ${String(offer['shop_sku'])}`);
        staged.push([stored, offer]);
      }
      for (const [stored, offer] of staged) {
        for (const f of optional) {
          if (offer[f] === undefined) delete stored[f];
          else stored[f] = offer[f];
        }
        stored['price'] = offer['price'];
        delete stored['applicable_pricing'];
        stored['quantity'] = offer['quantity'];
        stored['state_code'] = offer['state_code'];
      }
      return json({ import_id: this.#nextImportId++ }, 201);
    }
    m = null;
    return json({ status: 501, message: `The fake does not implement ${method} ${path}` }, 501);
  }

  #route(path: string, q: URLSearchParams, who: NonNullable<Who>): Response {
    const operator = who.role === 'operator';
    const ownShop = (shopId: unknown) => operator || shopId === (who as { shopId: number }).shopId;
    const operatorOnly = () => json({ status: 403, message: 'Forbidden: operator API' }, 403);
    switch (path) {
      case '/account':
        if (operator) return operatorOnly();
        return json(this.#poison([{ ...SHOPS[0], ...SHOP_PRIVATE_FIELDS }])[0]);
      case '/shops': {
        if (!operator) return operatorOnly();
        const ids = csv(q.get('shop_ids'))?.map(Number);
        const since = q.get('updated_since');
        const rows = this.#poison(SHOPS.map((s) => ({ ...s, ...SHOP_PRIVATE_FIELDS }))).filter(
          (s) =>
            (ids === undefined || ids.includes(s.shop_id)) &&
            (since === null || String(s.last_updated_date) >= since),
        );
        return json(this.#offsetPage('shops', rows, q));
      }
      case '/orders': {
        if (!operator && (q.has('commercial_ids') || q.has('shop_ids') || q.has('product_skus')))
          return json({ status: 400, message: 'Unknown parameter for shop API' }, 400);
        const ids = csv(q.get('order_ids'));
        const commercial = csv(q.get('commercial_ids'));
        const shops = csv(q.get('shop_ids'))?.map(Number);
        const states = csv(q.get('order_state_codes'));
        const skus = csv(q.get('product_skus'));
        const from = q.get('start_date');
        const to = q.get('end_date');
        const updFrom = q.get('start_update_date');
        const updTo = q.get('end_update_date');
        const incident = q.get('has_incident');
        const rows = this.#poison(this.#orders).filter(
          (o) =>
            ownShop(o['shop_id']) &&
            (ids === undefined || ids.includes(String(o['order_id']))) &&
            (commercial === undefined || commercial.includes(String(o['commercial_id']))) &&
            (shops === undefined || shops.includes(Number(o['shop_id']))) &&
            (states === undefined || states.includes(String(o['order_state']))) &&
            (skus === undefined ||
              (o['order_lines'] as Array<Record<string, unknown>>).some((l) =>
                skus.includes(String(l['product_sku'])),
              )) &&
            (from === null || String(o['created_date']) >= from) &&
            (to === null || String(o['created_date']) <= to) &&
            (updFrom === null || String(o['last_updated_date']) >= updFrom) &&
            (updTo === null || String(o['last_updated_date']) < updTo) &&
            (incident === null || String(o['has_incident']) === incident),
        );
        return json(this.#offsetPage('orders', rows, q));
      }
      case '/shipments': {
        const ids = q.getAll('order_id');
        const states = q.getAll('shipment_state_code');
        const own = new Set(ORDERS.filter((o) => ownShop(o['shop_id'])).map((o) => o['order_id']));
        const rows = this.#poison(SHIPMENTS).filter(
          (s) =>
            own.has(s['order_id']) &&
            (ids.length === 0 || ids.includes(String(s['order_id']))) &&
            (states.length === 0 || states.includes(String(s['status']))),
        );
        const limit = Number(q.get('limit') ?? 10);
        const start = Number((q.get('page_token') ?? 't0').slice(1));
        const page = rows.slice(start, start + limit);
        const next = start + limit < rows.length ? `t${start + limit}` : undefined;
        return json({ data: page, ...(next === undefined ? {} : { next_page_token: next }) });
      }
      case '/products/offers': {
        const skus = csv(q.get('product_ids')) ?? [];
        if (skus.length > 100) return json({ status: 400, message: 'Too many product ids' }, 400);
        const all = q.get('all_offers') === 'true';
        const shops = csv(q.get('shop_ids'))?.map(Number);
        const offers = this.#poison(this.#offers).filter(
          (o) =>
            ownShop(o['shop_id']) &&
            (all || o['active'] === true) &&
            (shops === undefined || shops.includes(Number(o['shop_id']))),
        );
        const products = skus
          .map((sku) => ({
            product_sku: sku,
            product_title: `Product ${sku}`,
            offers: offers.filter((o) => o['product_sku'] === sku),
          }))
          .filter((p) => p.offers.length > 0);
        return json({ products, total_count: products.length });
      }
      case '/hierarchies':
        return json({ hierarchies: this.#poison(HIERARCHIES) });
      case '/products/attributes': {
        const h = q.get('hierarchy');
        return json({
          attributes: this.#poison(ATTRIBUTES).filter(
            (a) => h === null || a['hierarchy_code'] === '' || a['hierarchy_code'] === h,
          ),
        });
      }
      case '/values_lists': {
        const code = q.get('code');
        return json({
          values_lists: this.#poison(VALUE_LISTS).filter((l) => code === null || l['code'] === code),
        });
      }
      case '/reasons':
        return json({ reasons: this.#poison(REASONS) });
      case '/locales':
        return json({ locales: [{ code: 'en_US', label: 'English (US)', platform_default: true }] });
      case '/shipping/carriers':
        return json({
          carriers: [
            {
              code: 'NORTHWIND',
              label: 'Northwind Parcel',
              tracking_url: 'https://track.example/{trackingId}',
            },
          ],
        });
      case '/products/imports': {
        const status = q.get('status');
        const since = q.get('last_request_date');
        const shop = q.get('shop_id');
        const rows = this.#poison(PRODUCT_IMPORTS).filter(
          (i) =>
            ownShop(i['shop_id']) &&
            (shop === null || !operator || i['shop_id'] === Number(shop)) &&
            (status === null || i['import_status'] === status) &&
            (since === null || String(i['date_created']) >= since),
        );
        return json({ product_import_trackings: rows, total_count: rows.length });
      }
      case '/additional_fields': {
        const entities = csv(q.get('entities'));
        return json({
          additional_fields: this.#poison(ADDITIONAL_FIELDS).filter(
            (f) => entities === undefined || entities.includes(String(f['entity'])),
          ),
        });
      }
      case '/documents': {
        const entities = csv(q.get('entities'));
        return json({
          documents: this.#poison(DOCUMENT_TYPES).filter(
            (d) => entities === undefined || (d['entities'] as string[]).some((e) => entities.includes(e)),
          ),
        });
      }
      case '/inbox/threads': {
        const type = q.get('entity_type');
        const ids = csv(q.get('entity_id'));
        if (ids !== undefined && type === null)
          return json({ status: 400, message: 'entity_type is required with entity_id' }, 400);
        const since = q.get('updated_since');
        // Observed: M11 refuses a date alone, a time without seconds and an offset without a colon.
        if (
          since !== null &&
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(since)
        )
          return json({ status: 400, message: 'Invalid field format: updated_since' }, 400);
        const withMessages = q.get('with_messages') === 'true';
        const rows = this.#poison(this.#threads)
          .filter(
            (t) =>
              ownShop(t['shop_id']) &&
              (type === null ||
                (t['entities'] as Array<Record<string, unknown>>).some((e) => e['type'] === type)) &&
              (ids === undefined ||
                (t['entities'] as Array<Record<string, unknown>>).some((e) =>
                  ids.includes(String(e['id'])),
                )) &&
              (since === null || String(t['date_updated']) >= since),
          )
          .map(({ shop_id: _s, messages, ...rest }) => (withMessages ? { ...rest, messages } : rest));
        return json(this.#seekPage(rows, q, 2));
      }
      case '/orders/documents': {
        const ids = csv(q.get('order_ids'));
        const own = new Set(ORDERS.filter((o) => ownShop(o['shop_id'])).map((o) => o['order_id']));
        return json({
          order_documents: this.#poison(ORDER_DOCUMENTS).filter(
            (d) => own.has(d['order_id']) && (ids === undefined || ids.includes(String(d['order_id']))),
          ),
        });
      }
      case '/returns': {
        const states = q.getAll('return_state');
        const commercial = q.getAll('order_commercial_id');
        const rows = this.#poison(RETURNS)
          .filter(
            (r) =>
              ownShop(r['shop_id']) &&
              (states.length === 0 || states.includes(String(r['state']))) &&
              (commercial.length === 0 || commercial.includes(String(r['order_commercial_id']))),
          )
          .map(({ shop_id: _s, ...rest }) => rest);
        return json(this.#seekPage(rows, q, 10));
      }
      case '/offers/imports': {
        const status = q.get('status');
        const shop = q.get('shop_id');
        const since = q.get('start_date');
        const rows = this.#poison(OFFER_IMPORTS).filter(
          (i) =>
            ownShop(i['shop_id']) &&
            (since === null || String(i['date_created']) >= since) &&
            (status === null || i['status'] === status) &&
            (shop === null || !operator || i['shop_id'] === Number(shop)),
        );
        return json(this.#seekPage(rows, q, 10));
      }
      case '/offers/pricing/imports': {
        const status = q.get('status');
        const ids = q.getAll('import_id');
        const shop = q.get('shop_id');
        // Observed: PRI02 answers an operator only for one named shop.
        if (operator && shop === null)
          return json({ status: 400, message: "Param 'shop_id' is required" }, 400);
        const rows = this.#poison(PRICE_IMPORTS).filter(
          (i) =>
            ownShop(i['shop_id']) &&
            (shop === null || !operator || i['shop_id'] === Number(shop)) &&
            (status === null || i['status'] === status) &&
            (ids.length === 0 || ids.includes(String(i['import_id']))),
        );
        return json(this.#seekPage(rows, q, 10));
      }
      case '/offers': {
        if (operator) return json({ status: 404, message: 'Not found' }, 404);
        const rows = this.#poison(this.#offers).filter((o) => ownShop(o['shop_id']));
        return json({ ...this.#offsetPage('offers', rows, q), total_count: rows.length });
      }
      case '/offers/export': {
        const since = q.get('last_request_date');
        const rows = OFFERS_EXPORT_ROWS.filter(
          (r) =>
            (since === null || r.updated >= since) &&
            (operator || r.line.split(';')[3] === String((who as { shopId: number }).shopId)),
        ).map((r) => r.line);
        const poison =
          this.#opts.poison === undefined
            ? []
            : [`3999;PRD-X;X-1;2002;${this.#opts.poison};1;1;true;2026-12-11T00:00:00Z`];
        const style = this.#opts.exportStyle ?? 'plain';
        if (style !== 'plain') {
          const cols = rows.map((l) => l.split(';'));
          if (style === 'renamed') {
            const out = cols.map((c, i) =>
              [
                c[0],
                c[1],
                c[2],
                c[3],
                c[4],
                i === 0 ? '1.234,50' : String(c[5]).replace('.', ','),
                c[6],
                c[7],
                c[8],
              ].join(';'),
            );
            const text = [
              'OfferId;ProductSku;ShopSku;ShopId;ShopName;Price;Qty;IsActive;DateUpdated',
              ...out.slice(0, 1),
              '   ',
              ';;;;;;;;',
              ...out.slice(1),
            ].join('\n');
            return new Response(text, { status: 200, headers: { 'content-type': 'text/csv' } });
          }
          const text = [
            'offer-id;product-sku;shop-sku;price;quantity;active;last-updated',
            ...cols.map((c) => [c[0], c[1], c[2], c[5], c[6], c[7], c[8]].join(';')),
          ].join('\n');
          return new Response(text, { status: 200, headers: { 'content-type': 'text/csv' } });
        }
        return new Response([OFFERS_EXPORT_HEADER, ...rows, ...poison].join('\n'), {
          status: 200,
          headers: { 'content-type': 'text/csv' },
        });
      }
      case '/shops/documents': {
        const ids = csv(q.get('shop_ids'))?.map(Number);
        const rows = this.#poison(SHOP_DOCUMENTS)
          .filter((d) => ownShop(d['shop_id']) && (ids === undefined || ids.includes(Number(d['shop_id']))))
          .map((d) =>
            operator ? d : Object.fromEntries(Object.entries(d).filter(([k]) => k !== 'shop_id')),
          );
        return json({ shop_documents: rows });
      }
      case '/invoices': {
        const shop = q.get('shop');
        const type = q.get('type') ?? 'AUTO_INVOICE';
        if (!INVOICE_TYPES.includes(type))
          return json({ status: 400, message: `Unknown invoice type ${type.slice(0, 40)}` }, 400);
        const end = q.get('end_date');
        const rows = this.#poison(INVOICES).filter(
          (i) =>
            ownShop(i['shop_id']) &&
            (shop === null || i['shop_id'] === Number(shop)) &&
            (end === null || String(i['date_created'] ?? '') <= end) &&
            i['type'] === type,
        );
        return json({ ...this.#offsetPage('invoices', rows, q) });
      }
    }
    const thread = /^\/inbox\/threads\/([0-9a-f-]+)$/.exec(path);
    if (thread) {
      const t = this.#poison(this.#threads).find((x) => x['id'] === thread[1] && ownShop(x['shop_id']));
      if (t === undefined) return json({ status: 404, message: 'Thread not found' }, 404);
      const { shop_id: _s, ...rest } = t;
      return json(rest);
    }
    const offerImport = /^\/offers\/imports\/(\d+)(\/error_report)?$/.exec(path);
    if (offerImport) {
      const i = this.#poison(OFFER_IMPORTS).find(
        (x) => x['import_id'] === Number(offerImport[1]) && ownShop(x['shop_id']),
      );
      if (i === undefined) return json({ status: 404, message: 'Import not found' }, 404);
      if (offerImport[2] === undefined) return json(i);
      if (i['has_error_report'] !== true) return json({ status: 404, message: 'Report not found' }, 404);
      return this.#report(OFFER_ERROR_REPORT);
    }
    const priceReport = /^\/offers\/pricing\/imports\/([A-Za-z0-9-]+)\/error_report$/.exec(path);
    if (priceReport) {
      const i = PRICE_IMPORTS.find((x) => x['import_id'] === priceReport[1] && ownShop(x['shop_id']));
      if (i === undefined || i['has_error_report'] !== true)
        return json({ status: 404, message: 'Report not found' }, 404);
      return this.#report(PRICE_ERROR_REPORT);
    }
    const stock = /^\/offers\/stock\/imports\/([A-Za-z0-9-]+)\/(status|error_report)$/.exec(path);
    if (stock) {
      const i = this.#poison(STOCK_IMPORTS).find((x) => x['import_id'] === stock[1] && ownShop(x['shop_id']));
      if (i === undefined) return json({ status: 404, message: 'Import not found' }, 404);
      if (stock[2] === 'status') return json(i);
      if (i['has_error_report'] !== true) return json({ status: 404, message: 'Report not found' }, 404);
      return this.#report(STOCK_ERROR_REPORT);
    }
    const offer = /^\/offers\/(\d+)$/.exec(path);
    if (offer) {
      const o = this.#poison(this.#offers).find(
        (x) => x['offer_id'] === Number(offer[1]) && ownShop(x['shop_id']),
      );
      return o === undefined ? json({ status: 404, message: 'Offer not found' }, 404) : json(o);
    }
    const imp = /^\/(products)\/imports\/(\d+)(\/error_report|\/transformation_error_report)?$/.exec(path);
    if (imp) {
      const i = this.#poison(PRODUCT_IMPORTS).find(
        (x) => x['import_id'] === Number(imp[2]) && ownShop(x['shop_id']),
      );
      if (i === undefined) return json({ status: 404, message: 'Import not found' }, 404);
      if (imp[3] === undefined) return json(i);
      // Like Mirakl: a report that does not exist for this import answers 404.
      const transformation = imp[3] === '/transformation_error_report';
      if (i[transformation ? 'has_transformation_error_report' : 'has_error_report'] !== true)
        return json({ status: 404, message: 'Report not found' }, 404);
      const base = transformation ? TRANSFORMATION_ERROR_REPORT : ERROR_REPORT;
      const report = this.#opts.poison === undefined ? base : `${base}\nLH-LAMP-05;1002;${this.#opts.poison}`;
      return new Response(report, { status: 200, headers: { 'content-type': 'text/csv' } });
    }
    return json({ status: 404, message: `No route ${path}` }, 404);
  }

  /** A CSV report, with a hostile line appended when poisoning. */
  #report(base: string): Response {
    const report = this.#opts.poison === undefined ? base : `${base}\nX-1;1;${this.#opts.poison}`;
    return new Response(report, { status: 200, headers: { 'content-type': 'text/csv' } });
  }

  /** Seek paging like Mirakl's `page_token` APIs: `data[]` and `next_page_token` while more rows exist. */
  #seekPage(rows: unknown[], q: URLSearchParams, size: number): Record<string, unknown> {
    const limit = Number(q.get('limit') ?? size);
    const start = Number((q.get('page_token') ?? 't0').slice(1));
    const next = start + limit < rows.length ? `t${start + limit}` : undefined;
    return {
      data: rows.slice(start, start + limit),
      ...(next === undefined ? {} : { next_page_token: next }),
    };
  }

  #offsetPage(key: string, rows: unknown[], q: URLSearchParams): Record<string, unknown> {
    const max = Number(q.get('max') ?? 10);
    const offset = Number(q.get('offset') ?? 0);
    return { [key]: rows.slice(offset, offset + max), total_count: rows.length };
  }
}
