// SPDX-License-Identifier: Apache-2.0
// MB_TRUSTED_PROXIES: which address the app throttles on (audit: behind a proxy, one bad client must not lock everyone out).
import { describe, expect, it } from 'vitest';
import { ConfigError } from '../src/config.ts';
import { clientAddress, parseTrustedProxies, proxyReportsHttp } from '../src/serve/client-address.ts';
import { parseServeEnv } from '../src/serve/env.ts';

const proxies = parseTrustedProxies(['10.0.0.0/8', '192.0.2.7', 'fd00::/8', '2001:db8:ffff::1']);
const none = parseTrustedProxies([]);

describe('parseTrustedProxies', () => {
  it('accepts addresses and CIDR ranges of both families', () => {
    expect(
      parseTrustedProxies(['10.0.0.1', '172.16.0.0/12', '::1', 'fd00::/8', '::ffff:10.0.0.1']),
    ).toHaveLength(5);
  });
  it('fails closed on anything else, without echoing the entry', () => {
    for (const bad of [
      '',
      'proxy.example.com',
      '10.0.0.1/33',
      '10.0.0.1/',
      '::1/129',
      '10.0.0.1/8/8',
      '300.1.1.1',
      '10.0.0.1/-1',
      'fe80::1%eth0',
    ]) {
      let message = '';
      try {
        parseTrustedProxies([bad]);
      } catch (e) {
        expect(e).toBeInstanceOf(ConfigError);
        message = (e as Error).message;
      }
      expect(message, bad).toMatch(/MB_TRUSTED_PROXIES must be/);
      if (bad.length > 3) expect(message).not.toContain(bad);
    }
  });
  it('is read from the environment and known to serve', () => {
    const base = { MB_DATABASE: '/tmp/x.db', MB_PUBLIC_URL: 'https://bridge.example.com' };
    expect(
      parseServeEnv({ ...base, MB_TRUSTED_PROXIES: '10.0.0.0/8, fd00::/8' }, { mode: 'serve' })
        .trustedProxies,
    ).toHaveLength(2);
    expect(parseServeEnv(base, { mode: 'serve' }).trustedProxies).toEqual([]);
    expect(() => parseServeEnv({ ...base, MB_TRUSTED_PROXIES: 'nope' }, { mode: 'serve' })).toThrow(
      /MB_TRUSTED_PROXIES/,
    );
  });
});

describe('clientAddress', () => {
  it('uses the socket when no proxy is configured, and ignores a client-supplied X-Forwarded-For', () => {
    expect(clientAddress('8.8.4.4', '9.9.9.9', none)).toBe('8.8.4.4');
    expect(clientAddress('::ffff:8.8.4.4', null, none)).toBe('8.8.4.4');
  });
  it('ignores X-Forwarded-For from an untrusted socket (spoofing)', () => {
    expect(clientAddress('8.8.4.4', '9.9.9.9, 10.0.0.1', proxies)).toBe('8.8.4.4');
    expect(clientAddress('2001:db8:1::5', '9.9.9.9', proxies)).toBe('2001:db8:1:0:0:0:0:5');
  });
  it('walks X-Forwarded-For from the right through trusted hops', () => {
    expect(clientAddress('10.0.0.2', '9.9.9.9', proxies)).toBe('9.9.9.9');
    expect(clientAddress('10.0.0.2', '8.8.8.8, 9.9.9.9, 10.0.0.3', proxies)).toBe('9.9.9.9');
    expect(clientAddress('10.0.0.2', '6.6.6.6, 10.0.0.9, 192.0.2.7', proxies)).toBe('6.6.6.6');
    // a spoofed left-most entry never wins over the real one the proxy appended
    expect(clientAddress('10.0.0.2', '1.1.1.1, 9.9.9.9', proxies)).toBe('9.9.9.9');
  });
  it('handles IPv6 and IPv4-mapped addresses on both sides', () => {
    expect(clientAddress('::ffff:10.0.0.2', '9.9.9.9', proxies)).toBe('9.9.9.9');
    expect(clientAddress('fd00::2', '2001:4860:4860::8888', proxies)).toBe('2001:4860:4860:0:0:0:0:8888');
    expect(clientAddress('10.0.0.2', '2001:4860:4860::8888, fd00::5', proxies)).toBe(
      '2001:4860:4860:0:0:0:0:8888',
    );
    expect(clientAddress('10.0.0.2', '::ffff:9.9.9.9', proxies)).toBe('9.9.9.9');
  });
  it('returns undefined for a missing, empty or malformed header from a proxy', () => {
    for (const header of [
      null,
      '',
      ' , ',
      'unknown',
      '9.9.9.9:8080',
      '9.9.9.9, not-an-ip',
      '999.1.1.1',
      'fe80::1%eth0',
    ]) {
      expect(clientAddress('10.0.0.2', header, proxies), String(header)).toBeUndefined();
    }
    expect(clientAddress('10.0.0.2', '10.0.0.3, 10.0.0.4', proxies)).toBeUndefined(); // only proxies
    expect(clientAddress(undefined, '9.9.9.9', proxies)).toBeUndefined();
    expect(clientAddress('garbage', null, proxies)).toBeUndefined();
  });
  it('gives no address for a loopback or private result when no proxy is configured', () => {
    for (const a of [
      '127.0.0.1',
      '::1',
      '10.1.2.3',
      '192.168.0.4',
      '172.17.0.1',
      'fd00::9',
      '::ffff:127.0.0.1',
    ])
      expect(clientAddress(a, null, none), a).toBeUndefined();
    // with proxies configured, a private client address behind them is a real address
    expect(clientAddress('10.0.0.2', '192.168.1.20', proxies)).toBe('192.168.1.20');
  });
});

describe('proxyReportsHttp (ADR-0038)', () => {
  it('believes a trusted proxy only', () => {
    expect(proxyReportsHttp('10.0.0.2', 'http', proxies)).toBe(true);
    expect(proxyReportsHttp('::ffff:10.0.0.2', ' HTTP ', proxies)).toBe(true);
    expect(proxyReportsHttp('8.8.4.4', 'http', proxies)).toBe(false);
    expect(proxyReportsHttp('10.0.0.2', 'http', none)).toBe(false);
    expect(proxyReportsHttp(undefined, 'http', proxies)).toBe(false);
  });
  it('takes http anywhere in several values, and nothing else', () => {
    for (const header of ['http, https', 'https, http', 'https,http,https'])
      expect(proxyReportsHttp('10.0.0.2', header, proxies), header).toBe(true);
    for (const header of [null, undefined, '', 'https', 'https, https', 'http/1.1', 'ws', ',,'])
      expect(proxyReportsHttp('10.0.0.2', header, proxies), String(header)).toBe(false);
  });
});
