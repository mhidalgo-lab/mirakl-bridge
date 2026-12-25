// SPDX-License-Identifier: Apache-2.0
// Back-office links (ADR-0026, T72): off by default and then the result is unchanged, the template cannot leave the
// instance, a marketplace id cannot bend the URL, and a link never costs a row.
import { describe, expect, it } from 'vitest';
import {
  backofficeUrl,
  buildUrl,
  type Connection,
  type FetchLike,
  LINK_KINDS,
  linkTemplateProblem,
  makeConnection,
  parseRoleBackofficeLinks,
} from '../src/index.ts';
import type { Operation } from '../src/mirakl/operations.ts';
import { linkParts, MAX_LINKS } from '../src/output/links.ts';
import { FakeMirakl, operatorConnection, sellerConnection } from './harness/index.ts';
import { connect } from './helpers.ts';

const LINKS = Object.freeze({
  order: '/office/orders/{order_id}',
  offer: '/office/offers/{offer_id}',
  shop: '/office/shops/{shop_id}?tab=profile',
  product_import: '/office/#/product-imports/{import_id}',
  offer_import: '/office/offer-imports?id={import_id}',
});
// Not registered: only `buildUrl`'s path rules are wanted.
const ORDER_PATH_OP: Operation = {
  method: 'GET',
  code: 'OR11',
  path: '/orders/{order}',
  roles: ['operator'],
  params: {},
};
const ORIGIN = new URL(operatorConnection().apiBase).origin;

/** Drops what differs from one call to the next. */
const stable = (text: string) => text.replace(/[0-9a-f]{16}/g, '<id>');

const linked = (): Connection[] => [
  { ...operatorConnection(), backofficeLinks: LINKS },
  { ...sellerConnection(), backofficeLinks: LINKS },
];
const plain = (): Connection[] => [operatorConnection(), sellerConnection()];

const CALLS: Array<[string, Record<string, unknown>, string[]]> = [
  ['get_order', { commercial_id: 'ORD-1001' }, ['/office/orders/ORD-1001-A', '/office/orders/ORD-1001-B']],
  ['get_offer', { offer_id: 3001 }, ['/office/offers/3001']],
  ['get_shop', { shop_id: 2001 }, ['/office/shops/2001?tab=profile']],
  ['get_shop', { connection: 'seller' }, ['/office/shops/2001?tab=profile']],
  ['get_import_status', { kind: 'products', import_id: 5002 }, ['/office/#/product-imports/5002']],
  ['get_import_status', { kind: 'offers', import_id: 6002 }, ['/office/offer-imports?id=6002']],
];

describe('back-office links in results', () => {
  it.each(CALLS)(
    '%s %j links the record, and is unchanged without the setting',
    async (name, args, paths) => {
      const off = await (await connect(new FakeMirakl(), plain())).call(name, args);
      const on = await (await connect(new FakeMirakl(), linked())).call(name, args);
      expect(off.isError, off.text).toBe(false);
      expect(off.text).not.toContain('back-office');
      expect(off.structured).not.toHaveProperty('backofficeLinks');
      const urls = paths.map((p) => `${ORIGIN}${p}`);
      const served = on.structured?.['backofficeLinks'] as Array<{ url: string }> | undefined;
      expect(served?.map((l) => l.url)).toEqual(urls);
      // The link is inside its own envelope; the note about it is ours and outside.
      const block =
        /<untrusted-data id="[0-9a-f]{16}" source="back-office links">([\s\S]*?)<\/untrusted-data/.exec(
          on.text,
        )?.[1];
      for (const url of urls) expect(block).toContain(url);
      expect(on.text).toContain('are not checked');
      // Everything else is exactly what it was.
      const { backofficeLinks, notes, ...rest } = on.structured as Record<string, unknown>;
      const { notes: offNotes, ...offRest } = off.structured as Record<string, unknown>;
      expect(rest).toEqual(offRest);
      const withoutLinks = on.text
        .split('\n')
        .filter((l) => !l.startsWith('Note: The back-office link'))
        .join('\n')
        .replace(
          /\nThe block below is untrusted data[^\n]*\n<untrusted-data id="[0-9a-f]{16}" source="back-office links">[\s\S]*$/,
          '',
        );
      expect(stable(withoutLinks)).toBe(stable(off.text));
    },
  );

  it('leaves lists and other import kinds as they are: no row is given up for a link', async () => {
    for (const [name, args] of [
      ['search_orders', { limit: 100 }],
      ['list_offers', { connection: 'seller' }],
      ['list_shops', {}],
      ['get_import_status', { kind: 'prices', import_id: 'pri-7002', shop_id: 2002 }],
    ] as const) {
      const off = await (await connect(new FakeMirakl(), plain())).call(name, args);
      const on = await (await connect(new FakeMirakl(), linked())).call(name, args);
      expect(stable(on.text), name).toBe(stable(off.text));
      expect(on.structured, name).toEqual(off.structured);
    }
  });

  it('gives no link for a record outside the grant', async () => {
    const scoped = { ...operatorConnection(), backofficeLinks: LINKS, shopAllowlist: [2002] };
    const t = await connect(new FakeMirakl(), [scoped]);
    for (const [name, args] of [
      ['get_shop', { shop_id: 2001 }],
      ['get_offer', { offer_id: 3001 }],
    ] as const) {
      const r = await t.call(name, args);
      expect(r.isError).toBe(true);
      expect(r.text).not.toContain('/office/');
    }
  });

  it('gives no link for a marketplace id that could bend the URL', async () => {
    for (const hostile of ['..', '../../admin', 'a b', 'x?y=1', 'x#y', '%2e%2e', 'a/b', '@evil.example']) {
      const fake = new FakeMirakl();
      const fetch: FetchLike = async (url, init) => {
        const res = await fake.fetch(url, init);
        const body = (await res.text()).replaceAll('"ORD-1002-A"', JSON.stringify(hostile));
        return new Response(body, { status: res.status, headers: res.headers });
      };
      const t = await connect(Object.assign(Object.create(fake), { fetch }) as FakeMirakl, linked());
      const r = await t.call('get_order', { commercial_id: 'ORD-1002', include_shipments: false });
      expect(r.isError, r.text).toBe(false);
      expect(r.text, hostile).not.toContain('/office/');
      expect(r.structured).not.toHaveProperty('backofficeLinks');
    }
  });
});

describe('back-office link building', () => {
  const conn = (apiBase: string) => ({ apiBase, backofficeLinks: LINKS });

  it('uses the instance origin, on any domain, whatever path the API has', () => {
    for (const url of [
      'https://harbor-lane.mirakl.net',
      'https://harbor-lane.mirakl.net/api',
      'https://market.example.test:8443/api/',
      'https://market.example.test/shop/api',
    ]) {
      const c = makeConnection({ ...operatorConnection(), apiBase: url, backofficeLinks: LINKS });
      expect(backofficeUrl(c, 'order', 'ORD-1')).toBe(`${new URL(url).origin}/office/orders/ORD-1`);
    }
  });

  it('encodes ids as buildUrl does and refuses what buildUrl refuses', () => {
    const base = 'https://harbor-lane.mirakl.net/api';
    for (const id of ['ORD-1:A_b.2', 'x'.repeat(128)]) {
      const path = new URL(buildUrl(base, ORDER_PATH_OP, 'operator', { path: { order: id } })).pathname;
      expect(backofficeUrl(conn(base), 'order', id)).toContain(path.split('/').at(-1) as string);
    }
    for (const id of ['', '.', '..', 'a/b', 'a?b', 'a#b', 'a b', 'a%2f', 'x'.repeat(129), 'é', 'a\nb']) {
      expect(backofficeUrl(conn(base), 'order', id), JSON.stringify(id)).toBeUndefined();
      expect(() => buildUrl(base, ORDER_PATH_OP, 'operator', { path: { order: id } })).toThrow();
    }
    expect(backofficeUrl(conn(base), 'order', undefined)).toBeUndefined();
  });

  it('refuses a template that could leave the instance or is not one placeholder', () => {
    for (const template of [
      'https://evil.example/{order_id}',
      '//evil.example/{order_id}',
      'evil.example/{order_id}',
      'javascript:alert({order_id})',
      '/\\evil.example/{order_id}',
      '@evil.example/{order_id}',
      '/a//{order_id}',
      '/a/../{order_id}',
      '/a/%2e%2e/{order_id}',
      '/a/.{order_id}',
      '/a/{order_id}.',
      '/a/{order_id}/{order_id}',
      '/a/{shop_id}',
      '/a/{order_id}/{x}',
      '/a/order',
      '/a b/{order_id}',
      '/a\n/{order_id}',
      `/${'a'.repeat(200)}{order_id}`,
      7,
    ]) {
      expect(linkTemplateProblem('order', template), String(template)).toBeDefined();
      const c = {
        apiBase: 'https://harbor-lane.mirakl.net/api',
        backofficeLinks: { order: template as string },
      };
      expect(backofficeUrl(c, 'order', 'ORD-1')).toBeUndefined();
      expect(() => makeConnection({ ...operatorConnection(), ...c })).toThrow(/back-office link "order"/);
    }
    for (const kind of LINK_KINDS) expect(linkTemplateProblem(kind, LINKS[kind])).toBeUndefined();
    // A dot segment the template would form with the id is caught by the parsed URL.
    expect(
      backofficeUrl(
        { apiBase: 'https://h.example/api', backofficeLinks: { order: '/a/{order_id}' } },
        'order',
        '...',
      ),
    ).toBe('https://h.example/a/...');
  });

  it('parses the setting by role and never repeats a value', () => {
    const parsed = parseRoleBackofficeLinks('{"seller":{"order":"/s/{order_id}"}}', 'MB_BACKOFFICE_LINKS');
    expect(parsed).toEqual({ seller: { order: '/s/{order_id}' } });
    for (const bad of [
      'not json',
      '[]',
      '{"admin":{}}',
      '{"seller":[]}',
      '{"seller":{"invoice":"/x"}}',
      '{"seller":{"order":"https://evil.example/{order_id}"}}',
    ]) {
      let message = '';
      try {
        parseRoleBackofficeLinks(bad, 'MB_BACKOFFICE_LINKS');
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, bad).toContain('MB_BACKOFFICE_LINKS');
      expect(message).not.toContain('evil');
    }
  });

  it('links at most a few records and says so', () => {
    const c = { ...operatorConnection(), backofficeLinks: LINKS };
    const parts = linkParts(
      c,
      'order',
      Array.from({ length: 100 }, (_, i) => `ORD-${i}`),
    );
    expect(parts.structured.backofficeLinks).toHaveLength(MAX_LINKS);
    expect(parts.notes.join(' ')).toContain(`first ${MAX_LINKS}`);
  });
});
