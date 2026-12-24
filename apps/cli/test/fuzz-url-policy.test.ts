// SPDX-License-Identifier: Apache-2.0
// Property: whatever text is given as an instance address, what the server policy accepts is an https address of an
// allowed host, and every private address is recognised in any spelling (THREAT_MODEL T3, T19). Node's BlockList is
// the independent oracle for address ranges.
import { BlockList, isIP } from 'node:net';
import {
  apiBaseProblems,
  isPrivateAddress,
  normaliseApiBase,
  serverInstanceProblems,
  serverTokenUrlProblems,
} from '@mirakl-bridge/core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fuzz, fuzzTimeout, hostileText } from '../../../packages/core/test/fuzz.ts';

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  PRIVATE.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::1', 128],
  ['::', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  PRIVATE.addSubnet(net, bits, 'ipv6');

const scheme = fc.constantFrom('https://', 'http://', 'HTTPS://', 'https:', 'https:\\\\', 'ftp://', '//', '');
const host = fc.oneof(
  fc.constantFrom(
    'acme.mirakl.net',
    'ACME.MIRAKL.NET.',
    'mirakl.net',
    'evil.example',
    'acme.mirakl.net.evil.example',
    'market.example.com',
    'evilmarket.example.com',
    'localhost',
    '127.1',
    '0x7f000001',
    '2130706433',
    '10.0.0.1',
    '[::1]',
    '[::ffff:10.0.0.1]',
    '[fd00::1]',
    '8.8.8.8',
    'acme.mirakl。net',
    'xn--mirakl.net',
  ),
  fc.ipV4(),
  fc.ipV6().map((a) => `[${a}]`),
  fc.domain(),
  fc.domain().map((d) => `${d}.mirakl.net`),
);
const url = fc.oneof(
  { arbitrary: hostileText(), weight: 1 },
  {
    arbitrary: fc
      .tuple(
        scheme,
        fc.oneof(
          { arbitrary: fc.constant(''), weight: 5 },
          { arbitrary: fc.constantFrom('a:b@', 'evil.example@', 'acme.mirakl.net\\@'), weight: 1 },
        ),
        host,
        fc.constantFrom('', '', ':443', ':8443', ':80'),
        fc.constantFrom('/api', '/api', '', '/x/api', '/api?x=1', '/api#f', '/api/../x'),
        fc.oneof({ arbitrary: fc.constant(''), weight: 6 }, { arbitrary: hostileText(3), weight: 1 }),
      )
      .map((parts) => parts.join('')),
    weight: 9,
  },
);

const ALLOWED = ['market.example.com'];
const bare = (hostname: string) =>
  hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');

describe('fuzz: instance URL policy', () => {
  it(
    'accepts only https addresses of allowed hosts, or private literals when opted in',
    () => {
      fc.assert(
        fc.property(url, fc.boolean(), (raw, allowPrivateAddresses) => {
          // The policy also sees addresses nobody normalised first (a stored row, a file).
          for (const base of [raw, normaliseApiBase(raw)]) {
            apiBaseProblems(base);
            const problems = serverInstanceProblems(base, { allowedDomains: ALLOWED, allowPrivateAddresses });
            if (problems.length > 0) continue;
            const u = new URL(base);
            expect(u.protocol).toBe('https:');
            expect([u.username, u.password, u.search, u.hash]).toEqual(['', '', '', '']);
            expect(['', '443']).toContain(u.port);
            expect(u.pathname.replace(/\/+$/, '').endsWith('/api'), base).toBe(true);
            const name = bare(u.hostname);
            if (isIP(name) === 0) {
              expect(
                name === 'market.example.com' ||
                  name.endsWith('.market.example.com') ||
                  name.endsWith('.mirakl.net'),
                name,
              ).toBe(true);
            } else {
              expect(allowPrivateAddresses).toBe(true);
              expect(isPrivateAddress(name)).toBe(true);
            }
            // Only an address is loopback by its number: "127.a.mirakl.net" is a name like any other.
            const loopback =
              isIP(name) === 4 ? name.startsWith('127.') : name === '::1' || name === 'localhost';
            expect(loopback, name).toBe(false);
          }
        }),
        // The host that only ends like an allowed domain is always tried.
        {
          ...fuzz(3000),
          examples: [
            ['https://evilmarket.example.com/api', false],
            ['https://127.a.aa.mirakl.net/api', false],
            ['https://127.0.0.1/api', true],
          ],
        },
      );
    },
    fuzzTimeout,
  );

  it(
    'accepts as a token URL only the Mirakl authentication servers',
    () => {
      fc.assert(
        fc.property(
          fc.oneof(
            url,
            fc
              .tuple(
                scheme,
                fc.constantFrom('auth.mirakl.net', 'auth.mirakl.net.evil.example'),
                hostileText(3),
              )
              .map((p) => `${p[0]}${p[1]}/oauth/token${p[2]}`),
          ),
          (raw) => {
            if (serverTokenUrlProblems(raw).length > 0) return;
            const u = new URL(raw);
            expect(u.protocol).toBe('https:');
            expect(u.hostname).toMatch(/^auth(-test|-preprod|-dev)?\.mirakl\.net$/);
            expect([u.username, u.password, u.port, u.search, u.hash, u.pathname]).toEqual([
              '',
              '',
              '',
              '',
              '',
              '/oauth/token',
            ]);
          },
        ),
        fuzz(1500),
      );
    },
    fuzzTimeout,
  );

  it(
    'recognises every private address, in every spelling',
    () => {
      const v4 = fc.ipV4();
      const address = fc.oneof(
        v4,
        fc.ipV6(),
        v4.map((a) => `::ffff:${a}`),
        fc
          .tuple(fc.constantFrom(10, 127, 169, 172, 192, 100, 0, 224), fc.nat(255), fc.nat(255), fc.nat(255))
          .map((o) => o.join('.')),
        fc.tuple(fc.constantFrom('fc00', 'fdff', 'fe80', 'febf', 'ff02'), fc.ipV6()).map(([p]) => `${p}::1`),
      );
      fc.assert(
        fc.property(address, (a) => {
          const family = isIP(a) === 4 ? 'ipv4' : 'ipv6';
          if (!PRIVATE.check(a, family)) return;
          expect(isPrivateAddress(a), a).toBe(true);
          // As the URL parser rewrites it, which is what the policy sees.
          const parsed = new URL(`https://${family === 'ipv6' ? `[${a}]` : a}/`).hostname;
          expect(isPrivateAddress(parsed), parsed).toBe(true);
        }),
        fuzz(3000),
      );
    },
    fuzzTimeout,
  );

  it('never throws on any text', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (text) => {
        isPrivateAddress(text);
        serverInstanceProblems(text);
        serverTokenUrlProblems(text);
        apiBaseProblems(normaliseApiBase(text));
      }),
      fuzz(1000),
    );
  });
});
