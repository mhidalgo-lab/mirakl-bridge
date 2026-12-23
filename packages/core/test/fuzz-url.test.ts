// SPDX-License-Identifier: Apache-2.0
// Property: for every operation of the catalogue, any parameter value is refused or yields a URL with exactly the
// configured origin and the operation's path shape and parameters (AGENTS.md rule 2; THREAT_MODEL T3, T6).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildUrl, definedOperations, MbError, type Operation, type Role } from '../src/index.ts';
import { fuzz, fuzzTimeout, hostileText } from './fuzz.ts';

const BASES = [
  'https://harbor-lane.mirakl.net/api',
  'https://harbor-lane.mirakl.net/api///',
  'https://market.example.com/mirakl/api',
  'http://127.0.0.1:8080/api',
];

const plausible = fc.constantFrom(
  'ORD-1001-A',
  '2001',
  '5002',
  'a1:b.c_d-e',
  '2026-01-31T00:00:00Z',
  'en_GB',
);
const scalar = fc.oneof(
  hostileText(),
  plausible,
  fc.integer(),
  fc.double(),
  fc.boolean(),
  fc.constant(undefined),
);
const value = fc.oneof(scalar, fc.array(fc.oneof(hostileText(), plausible, fc.integer()), { maxLength: 4 }));

function inputs(op: Operation) {
  const names = [...op.path.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1] as string);
  const path = fc.record(
    Object.fromEntries(names.map((n) => [n, fc.oneof(plausible, hostileText(), fc.integer())])),
  );
  const declared = Object.keys(op.params);
  const query = fc
    .tuple(
      fc.record(Object.fromEntries(declared.map((n) => [n, value])), { requiredKeys: [] }),
      // Now and then a parameter the operation does not define.
      fc.option(fc.tuple(hostileText(), value), { nil: undefined, freq: 8 }),
    )
    .map(([known, extra]) =>
      extra === undefined ? known : Object.fromEntries([...Object.entries(known), extra]),
    );
  return fc.record({
    base: fc.constantFrom(...BASES),
    role: fc.constantFrom<Role>('operator', 'seller'),
    path,
    query,
  });
}

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe('fuzz: buildUrl over every operation', () => {
  it('covers the whole catalogue', () => {
    expect(definedOperations().length).toBeGreaterThan(40);
  });

  it.each(definedOperations().map((op) => [op.code, op] as const))(
    '%s is refused or keeps the origin, path shape and parameters',
    (_code, op) => {
      fc.assert(
        fc.property(inputs(op), ({ base, role, path, query }) => {
          let url: string;
          try {
            url = buildUrl(base, op, role, { path, query: query as never });
          } catch (error) {
            // A typed refusal, or the programming error of a parameter the operation does not have.
            if (!(error instanceof MbError))
              expect((error as Error).message).toMatch(
                /is not defined for this operation|missing path parameter/,
              );
            return;
          }
          const want = new URL(base);
          const got = new URL(url);
          expect(url).not.toMatch(/[\s\p{Cc}\\#]/u);
          expect(got.href).toBe(url);
          expect(got.origin).toBe(want.origin);
          expect([got.username, got.password, got.hash]).toEqual(['', '', '']);

          const shape = `${literal(want.pathname.replace(/\/+$/, ''))}${literal(op.path).replace(/\\\{[a-z_]+\\\}/g, '([^/]+)')}`;
          const segments = new RegExp(`^${shape}$`).exec(got.pathname);
          expect(segments, got.pathname).not.toBeNull();
          const names = [...op.path.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1] as string);
          names.forEach((name, i) => {
            const segment = segments?.[i + 1] as string;
            expect(decodeURIComponent(segment)).toBe(String(path[name]));
            expect(segment).not.toMatch(/^\.{1,2}$|%2f|%5c|%00/i);
          });

          const sent = [...new Set(got.searchParams.keys())];
          for (const key of sent) {
            expect(Object.hasOwn(op.params, key), key).toBe(true);
            const spec = op.params[key];
            expect(spec?.roles?.includes(role) ?? true).toBe(true);
            const given = (query as Record<string, unknown>)[key];
            const expected =
              spec?.type === 'csv'
                ? [(given as unknown[]).map(String).join(',')]
                : spec?.type === 'multi'
                  ? (given as unknown[]).map(String)
                  : [String(given)];
            // URLSearchParams replaces a lone surrogate with U+FFFD.
            expect(got.searchParams.getAll(key)).toEqual(
              expected.map((v) => v.replace(/\p{Cs}/gu, '\ufffd')),
            );
            for (const v of expected) expect(v).not.toMatch(/\p{Cc}/u);
          }
        }),
        fuzz(150),
      );
    },
    fuzzTimeout,
  );
});
