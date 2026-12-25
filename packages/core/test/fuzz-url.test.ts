// SPDX-License-Identifier: Apache-2.0
// Property: for every operation of the catalogue, any parameter value is refused or yields a URL with exactly the
// configured origin and the operation's path shape and parameters (AGENTS.md rule 2; THREAT_MODEL T3, T6).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildUrl, definedOperations, MbError, type Operation, type Role } from '../src/index.ts';
import { fullDateTime } from '../src/mirakl/client.ts';
import type { ParamType } from '../src/mirakl/operations.ts';
import { fuzz, fuzzTimeout, hostileText } from './fuzz.ts';

const BASES = [
  'https://harbor-lane.mirakl.net/api',
  'https://harbor-lane.mirakl.net/api///',
  'https://market.example.com/mirakl/api',
  'http://127.0.0.1:8080/api',
];

const dates = fc.constantFrom('2026-01-31', '2026-01-31T00:00:00Z', '2026-01-31T10:20+02:00');
const plausible = fc.constantFrom('ORD-1001-A', '2001', '5002', 'a1:b.c_d-e', 'en_GB');
/** A value each parameter type accepts. */
const VALID: Readonly<Record<ParamType, fc.Arbitrary<unknown>>> = {
  int: fc.nat(),
  bool: fc.boolean(),
  datetime: dates,
  instant: dates,
  string: plausible,
  csv: fc.array(plausible, { minLength: 1, maxLength: 3 }),
  multi: fc.array(plausible, { minLength: 1, maxLength: 3 }),
};
const hostileItem = fc.oneof(hostileText(), fc.constantFrom('a,b', 'a\nb', '\0', 'x'.repeat(129)));
/** Anything a parameter should not take, lists that are too long or carry one bad item included. */
const HOSTILE: fc.Arbitrary<unknown> = fc.oneof(
  hostileText(),
  hostileItem,
  fc.integer(),
  fc.double(),
  fc.boolean(),
  fc.constantFrom('yesterday', '2026-01-31T00:00:00Z&x=1', '2026-13', 'x'.repeat(257), ''),
  fc.constant([]),
  fc.constant(Array.from({ length: 101 }, () => 'a')),
  fc.tuple(plausible, hostileItem).map(([a, b]) => [a, b]),
);

/** A call the operation accepts, and in two of three runs one hostile thing put into it. */
function inputs(op: Operation) {
  const names = [...op.path.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1] as string);
  const declared = Object.entries(op.params);
  return fc.constantFrom<Role>(...op.roles).chain((role) => {
    const usable = declared.filter(([, spec]) => spec.roles?.includes(role) ?? true);
    const valid = fc.record({
      base: fc.constantFrom(...BASES),
      role: fc.constant(role),
      path: fc.record(Object.fromEntries(names.map((n) => [n, plausible]))),
      query: fc.record(Object.fromEntries(usable.map(([n, spec]) => [n, VALID[spec.type]])), {
        requiredKeys: [],
      }),
    });
    const spoil = [
      fc.constant(undefined),
      ...names.map((n) => fc.oneof(hostileText(), fc.integer()).map((v) => ['path', n, v] as const)),
      ...declared.map(([n]) => HOSTILE.map((v) => ['query', n, v] as const)),
      // A parameter the operation does not define, and a role it may not have.
      fc.tuple(hostileText(), HOSTILE).map(([n, v]) => ['query', n, v] as const),
      fc.constantFrom<Role>('operator', 'seller').map((r) => ['role', 'role', r] as const),
    ];
    return fc
      .tuple(
        valid,
        fc.oneof(
          { arbitrary: spoil[0] as fc.Arbitrary<undefined>, weight: 1 },
          { arbitrary: fc.oneof(...spoil.slice(1)), weight: 2 },
        ),
      )
      .map(([call, change]) => {
        if (change === undefined) return call;
        const [where, name, value] = change;
        if (where === 'role') return { ...call, role: value as Role };
        return { ...call, [where]: { ...call[where], [name]: value } };
      });
  });
}

/** What the operation may send for each type, said here independently of the code under test. */
const DATETIME = /^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?)?$/;

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe('fuzz: buildUrl over every operation', () => {
  it('covers the whole catalogue', () => {
    expect(definedOperations().length).toBeGreaterThan(40);
  });

  it.each(definedOperations().map((op) => [op.code, op] as const))(
    '%s is refused or keeps the origin, path shape and parameters',
    (_code, op) => {
      let accepted = 0;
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
          accepted++;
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
                  : spec?.type === 'instant'
                    ? [fullDateTime(String(given))]
                    : [String(given)];
            // URLSearchParams replaces a lone surrogate with U+FFFD.
            expect(got.searchParams.getAll(key)).toEqual(
              expected.map((v) => v.replace(/\p{Cs}/gu, '\ufffd')),
            );
            for (const v of expected) expect(v).not.toMatch(/\p{Cc}/u);
            if (spec?.type === 'datetime') expect(String(given)).toMatch(DATETIME);
            if (spec?.type === 'csv' || spec?.type === 'multi') {
              const items = (given as unknown[]).map(String);
              expect(items.length).toBeGreaterThan(0);
              expect(items.length).toBeLessThanOrEqual(100);
              for (const item of items) expect(item).toMatch(/^[^,]{1,128}$/);
            }
          }
        }),
        fuzz(150),
      );
      // A property over refused calls only proves nothing.
      expect(accepted).toBeGreaterThan(0);
    },
    fuzzTimeout,
  );
});
