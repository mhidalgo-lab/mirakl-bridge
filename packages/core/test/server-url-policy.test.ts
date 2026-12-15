// SPDX-License-Identifier: Apache-2.0
// Instance URL policy for servers (P2-15).
import { describe, expect, it } from 'vitest';
import {
  allowedDomainProblems,
  isPrivateAddress,
  KNOWN_TOKEN_URLS,
  serverInstanceProblems,
  serverTokenUrlProblems,
  tokenUrlForEnvironment,
} from '../src/index.ts';

const ok = (url: string, policy = {}) => expect(serverInstanceProblems(url, policy), url).toEqual([]);
const refused = (url: string, policy = {}) =>
  expect(serverInstanceProblems(url, policy).length, url).toBeGreaterThan(0);

describe('serverInstanceProblems', () => {
  it('accepts mirakl.net hosts, upper case and trailing dot included', () => {
    ok('https://acme.mirakl.net/api');
    ok('https://acme-test.eu.mirakl.net/api');
    ok('https://ACME.Mirakl.NET/api');
    ok('https://acme.mirakl.net./api');
    ok('https://acme.mirakl.net:443/api');
  });

  it('keeps the stdio rules', () => {
    refused('https://acme.mirakl.net');
    refused('https://acme.mirakl.net/api?x=1');
    refused('https://acme.mirakl.net/api#x');
    refused('not a url');
    refused('http://acme.mirakl.net/api');
    refused('ftp://acme.mirakl.net/api');
  });

  it('refuses lookalike hosts, userinfo and ports', () => {
    for (const url of [
      'https://mirakl.net.evil.example/api',
      'https://acme.mirakl.net.evil.example/api',
      'https://evilmirakl.net/api',
      'https://acme-mirakl.net/api',
      'https://mirakl.net/api',
      'https://acme.mirakl.net@evil.example/api',
      'https://evil.example@acme.mirakl.net/api',
      'https://user:pw@acme.mirakl.net/api',
      'https://acme.mirakl.net:8443/api',
      'https://acme.mirakl.net%2eevil.example/api',
    ])
      refused(url);
  });

  it('judges the host the way fetch will parse it (a backslash ends the host)', () => {
    ok('https://acme.mirakl.net\\@evil.example/api');
    refused('https://evil.example\\@acme.mirakl.net/api');
  });

  it('allows a custom domain only when listed, with its subdomains', () => {
    const policy = { allowedDomains: ['market.example.com'] };
    refused('https://market.example.com/api');
    ok('https://market.example.com/api', policy);
    ok('https://eu.market.example.com/api', policy);
    ok('https://EU.Market.Example.com./api', policy);
    refused('https://example.com/api', policy);
    refused('https://notmarket.example.com/api', policy);
    refused('https://market.example.com.evil.example/api', policy);
  });

  it('refuses IP literals unless private addresses are allowed, and public ones always', () => {
    const allow = { allowPrivateAddresses: true };
    for (const ip of [
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '100.64.0.1',
      '169.254.169.254',
    ])
      for (const url of [`https://${ip}/api`]) {
        refused(url);
        ok(url, allow);
      }
    for (const ip of ['[fd00::1]', '[fe80::1]', '[fc00::5]', '[::ffff:10.0.0.1]', '[::ffff:a00:1]']) {
      refused(`https://${ip}/api`);
      ok(`https://${ip}/api`, allow);
    }
    refused('https://8.8.8.8/api', allow);
    refused('https://8.8.8.8/api');
    refused('https://[2606:4700::1111]/api', allow);
    refused('https://[::ffff:8.8.8.8]/api', allow);
  });

  it('judges IPv4 in decimal, octal, hex and short forms as the URL parser normalises them', () => {
    const allow = { allowPrivateAddresses: true };
    // 2130706433 = 127.0.0.1, 0x7f000001 = 127.0.0.1, 017700000001 = 127.0.0.1, 127.1 = 127.0.0.1
    for (const host of ['2130706433', '0x7f000001', '017700000001', '127.1', '0177.0.0.1']) {
      refused(`https://${host}/api`);
      refused(`https://${host}/api`, allow);
      expect(serverInstanceProblems(`https://${host}/api`, { testMode: true })).toEqual([]);
    }
    // 167772161 = 10.0.0.1, 0xc0a80101 = 192.168.1.1
    for (const host of ['167772161', '0xc0a80101', '0300.0250.1.1']) {
      refused(`https://${host}/api`);
      ok(`https://${host}/api`, allow);
    }
    // 134744072 = 8.8.8.8
    refused('https://134744072/api', allow);
  });

  it('allows loopback only in test mode, over http or https', () => {
    for (const url of [
      'http://127.0.0.1:8080/api',
      'http://localhost:9999/api',
      'https://127.0.0.1/api',
      'http://[::1]:8080/api',
      'http://[::ffff:7f00:1]/api',
      'http://127.8.9.10/api',
    ]) {
      refused(url);
      refused(url, { allowPrivateAddresses: true });
      ok(url, { testMode: true });
    }
    refused('http://example.com/api', { testMode: true });
    refused('http://acme.mirakl.net/api', { testMode: true });
    refused('http://10.0.0.1/api', { testMode: true, allowPrivateAddresses: true });
    refused('ftp://127.0.0.1/api', { testMode: true });
  });

  it('does not echo the URL beyond a host', () => {
    const problems = serverInstanceProblems('https://user:secret-pw@evil.example/api?token=abc#frag');
    expect(problems.join(' ')).not.toMatch(/secret-pw|token=abc|#frag/);
  });
});

describe('isPrivateAddress', () => {
  it('covers every special range, IPv4 and IPv6', () => {
    const yes = [
      '0.0.0.0',
      '10.0.0.1',
      '127.0.0.1',
      '100.64.0.1',
      '100.127.255.255',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.0.1',
      '192.0.0.1',
      '192.0.2.1',
      '192.168.0.1',
      '198.18.0.1',
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      '[::1]',
      'fc00::1',
      'fdff::1',
      'fe80::1',
      'FE80::ABCD',
      'fec0::1',
      'ff02::1',
      '2001:db8::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:10.1.2.3',
      '::ffff:169.254.169.254',
      '64:ff9b::a00:1',
      '::10.0.0.1',
      '2002:0a00:0001::1',
      '0:0:0:0:0:ffff:c0a8:1',
    ];
    for (const ip of yes) expect(isPrivateAddress(ip), ip).toBe(true);
  });

  it('is false for public addresses and for things that are not addresses', () => {
    const no = [
      '8.8.8.8',
      '1.1.1.1',
      '100.63.255.255',
      '100.128.0.1',
      '172.15.0.1',
      '172.32.0.1',
      '169.253.0.1',
      '192.169.0.1',
      '223.255.255.255',
      '2606:4700::1111',
      '2001:4860:4860::8888',
      '::ffff:8.8.8.8',
      '::ffff:808:808',
      'acme.mirakl.net',
      '',
      '999.1.1.1',
    ];
    for (const ip of no) expect(isPrivateAddress(ip), ip).toBe(false);
  });
});

describe('allowedDomainProblems', () => {
  it('accepts plain lower-case domains and refuses the rest', () => {
    expect(allowedDomainProblems(['market.example.com', 'shop.example.co.uk'])).toEqual([]);
    for (const bad of [
      '*.example.com',
      'Example.com',
      'example.com.',
      'https://example.com',
      'example.com:8443',
      'example.com/api',
      'localhost',
      '10.0.0.1',
      '1.2.3.4',
      '',
      'exa mple.com',
      'mirakl.net',
      'acme.mirakl.net',
    ])
      expect(allowedDomainProblems([bad]).length, bad).toBeGreaterThan(0);
  });
});

describe('server token URLs', () => {
  it('accepts exactly the known authentication hosts', () => {
    for (const url of KNOWN_TOKEN_URLS) expect(serverTokenUrlProblems(url)).toEqual([]);
    for (const env of ['production', 'test', 'preprod', 'dev'] as const)
      expect(KNOWN_TOKEN_URLS).toContain(tokenUrlForEnvironment(env));
    for (const bad of [
      'https://other.mirakl.net/oauth/token',
      'https://auth.mirakl.net/oauth/token?x=1',
      'https://auth.mirakl.net/other',
      'https://auth.mirakl.net:8443/oauth/token',
      'http://auth.mirakl.net/oauth/token',
      'https://user@auth.mirakl.net/oauth/token',
      'https://auth.mirakl.net.evil.example/oauth/token',
      'https://evil.example/oauth/token',
      'nope',
    ])
      expect(serverTokenUrlProblems(bad).length, bad).toBeGreaterThan(0);
  });
});
