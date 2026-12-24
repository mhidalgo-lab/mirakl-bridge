// SPDX-License-Identifier: Apache-2.0
// The client address the app throttles and blocks on (ADR-0018, MB_TRUSTED_PROXIES). Behind a reverse proxy every
// connection comes from the proxy, so the socket address alone would lock every user out after a few bad requests.
// The same proxies, and only they, are believed about plain http (ADR-0038, `proxyReportsHttp`).
// The rule: a request whose socket is NOT a configured proxy is judged by its socket (X-Forwarded-For is the client's to
// set and is ignored); one whose socket IS a proxy is judged by the first untrusted hop of X-Forwarded-For, read from
// the right. When nothing trustworthy is known, or the address is loopback/private and no proxy is configured (so it
// is shared by everyone), there is no address: the app then never blocks on it.
import { isIP } from 'node:net';
import { isPrivateAddress } from '@mirakl-bridge/core';
import { ConfigError } from '../config.ts';

export interface Cidr {
  readonly bytes: readonly number[];
  readonly prefix: number;
}

/** Bytes of an address (4 for IPv4, 16 for IPv6). IPv4-mapped IPv6 becomes IPv4. Undefined when not an address. */
export function ipBytes(text: string): number[] | undefined {
  let s = text.trim();
  const zone = s.indexOf('%');
  if (zone !== -1) s = s.slice(0, zone);
  const family = isIP(s);
  if (family === 4) return s.split('.').map(Number);
  if (family !== 6) return undefined;
  const halves = s.toLowerCase().split('::');
  const parse = (part: string): number[] => {
    if (part === '') return [];
    const groups = part.split(':');
    const out: number[] = [];
    for (const g of groups) {
      if (g.includes('.')) {
        const v4 = g.split('.').map(Number);
        out.push(((v4[0] as number) << 8) | (v4[1] as number), ((v4[2] as number) << 8) | (v4[3] as number));
      } else out.push(Number.parseInt(g, 16));
    }
    return out;
  };
  const head = parse(halves[0] as string);
  const tail = halves.length === 2 ? parse(halves[1] as string) : [];
  const groups =
    halves.length === 2 ? [...head, ...new Array(8 - head.length - tail.length).fill(0), ...tail] : head;
  if (groups.length !== 8) return undefined;
  const bytes = groups.flatMap((g) => [g >> 8, g & 255]);
  const mapped = bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 255 && bytes[11] === 255;
  return mapped ? bytes.slice(12) : bytes;
}

/** The address in one canonical spelling, so it is a stable key. */
export function canonicalAddress(bytes: readonly number[]): string {
  if (bytes.length === 4) return bytes.join('.');
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2)
    groups.push((((bytes[i] as number) << 8) | (bytes[i + 1] as number)).toString(16));
  return groups.join(':');
}

/** Parses MB_TRUSTED_PROXIES entries (`10.0.0.5`, `10.0.0.0/8`, `fd00::/8`). Messages never echo the entries. */
export function parseTrustedProxies(entries: readonly string[]): Cidr[] {
  return entries.map((entry) => {
    const [addr = '', prefixText, ...extra] = entry.split('/');
    const bytes = addr.includes('%') ? undefined : ipBytes(addr);
    const max = bytes === undefined ? 0 : bytes.length * 8;
    const prefix = prefixText === undefined ? max : /^\d{1,3}$/.test(prefixText) ? Number(prefixText) : -1;
    if (bytes === undefined || extra.length > 0 || prefix < 0 || prefix > max)
      throw new ConfigError(
        'MB_TRUSTED_PROXIES must be a comma-separated list of IP addresses or CIDR ranges (IPv4 or IPv6) of your reverse proxies, such as 10.0.0.5 or 172.16.0.0/12.',
      );
    return { bytes, prefix };
  });
}

export function inCidr(bytes: readonly number[], cidr: Cidr): boolean {
  if (bytes.length !== cidr.bytes.length) return false;
  let bits = cidr.prefix;
  for (let i = 0; bits > 0; i++, bits -= 8) {
    const mask = bits >= 8 ? 0xff : (0xff << (8 - bits)) & 0xff;
    if (((bytes[i] as number) & mask) !== ((cidr.bytes[i] as number) & mask)) return false;
  }
  return true;
}

/** The address of a request, as described at the top of this file. */
export function clientAddress(
  socketAddress: string | undefined,
  forwardedFor: string | null | undefined,
  trusted: readonly Cidr[],
): string | undefined {
  const socket = socketAddress === undefined ? undefined : ipBytes(socketAddress);
  if (socket === undefined) return undefined;
  let result: number[] | undefined = socket;
  if (trusted.some((c) => inCidr(socket, c))) {
    result = undefined;
    if (forwardedFor !== null && forwardedFor !== undefined) {
      const hops = forwardedFor.split(',');
      for (let i = hops.length - 1; i >= 0; i--) {
        const hop = ipBytes((hops[i] as string).trim());
        if (hop === undefined || (hops[i] as string).includes('%')) break; // malformed: no address
        if (trusted.some((c) => inCidr(hop, c))) continue;
        result = hop;
        break;
      }
    }
  }
  if (result === undefined) return undefined;
  const text = canonicalAddress(result);
  if (trusted.length === 0 && isPrivateAddress(text)) return undefined; // shared by everyone: never block on it
  return text;
}

/**
 * Whether a trusted proxy says the client used plain http (ADR-0038). Read only when the socket is a configured proxy.
 * No header, or any other value, says nothing. The header may hold several values (repeated headers, or a chain that
 * appends): `http` anywhere counts, because which value a chain means is not known and a client that adds its own can
 * only get its own request refused.
 */
export function proxyReportsHttp(
  socketAddress: string | undefined,
  forwardedProto: string | null | undefined,
  trusted: readonly Cidr[],
): boolean {
  if (forwardedProto === null || forwardedProto === undefined) return false;
  const socket = socketAddress === undefined ? undefined : ipBytes(socketAddress);
  if (socket === undefined || !trusted.some((c) => inCidr(socket, c))) return false;
  return forwardedProto.split(',').some((value) => value.trim().toLowerCase() === 'http');
}
