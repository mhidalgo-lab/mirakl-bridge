// SPDX-License-Identifier: Apache-2.0
// The DNS re-check before outbound requests (T19): a name that now resolves to a private address is refused.
import { isMbError } from '@mirakl-bridge/core';
import { describe, expect, it } from 'vitest';
import { dnsCheckedFetch } from '../src/serve/dns-fetch.ts';

function setup(answers: Record<string, string[] | Error>, allowPrivateAddresses = false) {
  let clock = 1_000;
  const lookups: string[] = [];
  const reached: string[] = [];
  const fetch = dnsCheckedFetch({
    allowPrivateAddresses,
    now: () => clock,
    resolve: async (h) => {
      lookups.push(h);
      const a = answers[h];
      if (a === undefined) throw new Error('ENOTFOUND');
      if (a instanceof Error) throw a;
      return a;
    },
    inner: async (url) => {
      reached.push(url);
      return new Response('ok');
    },
  });
  return { fetch, lookups, reached, advance: (ms: number) => (clock += ms) };
}

describe('dnsCheckedFetch', () => {
  it('lets a host with public addresses through, resolving once per minute', async () => {
    const s = setup({ 'shop.example.com': ['93.184.216.34', '2606:2800:220:1::1'] });
    await s.fetch('https://shop.example.com/a', { redirect: 'follow' });
    await s.fetch('https://shop.example.com/b', {});
    expect(s.lookups).toHaveLength(1);
    s.advance(61_000);
    await s.fetch('https://shop.example.com/c', {});
    expect(s.lookups).toHaveLength(2);
    expect(s.reached).toHaveLength(3);
  });
  it('refuses when any address is private, and when the host cannot be resolved', async () => {
    const s = setup({ 'rebind.example.com': ['93.184.216.34', '10.0.0.5'], 'ula.example.com': ['fd00::1'] });
    for (const url of [
      'https://rebind.example.com/',
      'https://ula.example.com/',
      'https://gone.example.com/',
    ]) {
      const error = await s.fetch(url, {}).catch((e: unknown) => e);
      expect(isMbError(error), url).toBe(true);
      expect(String((error as Error).message)).not.toContain('10.0.0.5');
    }
    expect(s.reached).toEqual([]);
  });
  it('sees a rebinding after the cache expires', async () => {
    const answers: Record<string, string[]> = { 'shop.example.com': ['93.184.216.34'] };
    const s = setup(answers);
    await s.fetch('https://shop.example.com/', {});
    answers['shop.example.com'] = ['127.0.0.1'];
    await s.fetch('https://shop.example.com/', {}); // still cached
    s.advance(61_000);
    await expect(s.fetch('https://shop.example.com/', {})).rejects.toThrow(
      /does not resolve to a public address/,
    );
  });
  it('does no lookup for IP literals, and none when private addresses are allowed', async () => {
    const s = setup({});
    await s.fetch('https://93.184.216.34/', {});
    await s.fetch('https://[2606:2800:220:1::1]/', {});
    expect(s.lookups).toEqual([]);
    const allow = setup({ 'intranet.example.com': ['10.0.0.5'] }, true);
    await allow.fetch('https://intranet.example.com/', {});
    expect(allow.lookups).toEqual([]);
  });
});
