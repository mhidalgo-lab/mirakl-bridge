// SPDX-License-Identifier: Apache-2.0

import { Secret } from '@mirakl-bridge/core';
import type { SealedSecret } from '@mirakl-bridge/storage';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  generateMasterKey,
  KeyError,
  loadKeyring,
  parseMasterKey,
  rewrap,
  seal,
  sealedVersion,
  unseal,
} from '../src/index.ts';

const INSPECT = Symbol.for('nodejs.util.inspect.custom');
/** Everything a Node inspect of the value could show: own keys (incl. symbols), the custom hook's output, prototype keys. */
function inspect(v: object): string {
  const hook = (v as Record<symbol, unknown>)[INSPECT];
  const own = Reflect.ownKeys(v).map((k) => `${String(k)}=${String((v as Record<PropertyKey, unknown>)[k])}`);
  return [
    typeof hook === 'function' ? String(hook()) : '',
    ...own,
    ...Object.getOwnPropertyNames(Object.getPrototypeOf(v)),
  ].join(' ');
}

const K1 = generateMasterKey(1);
const K2 = generateMasterKey(2);

async function code(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    return e instanceof KeyError ? e.code : `other:${String(e)}`;
  }
  return undefined;
}

function flip(b64: string, at = 3): string {
  const c = b64[at] === 'A' ? 'B' : 'A';
  return b64.slice(0, at) + c + b64.slice(at + 1);
}

describe('master key parsing', () => {
  it('round trips generateMasterKey', () => {
    const k = parseMasterKey(K1);
    expect(k.version).toBe(1);
    expect(k.raw).toHaveLength(32);
  });

  it.each([
    '',
    'v1',
    'v0:' + 'A'.repeat(43),
    'v1000001:' + 'A'.repeat(43),
    'v1:' + 'A'.repeat(42),
    'v1:' + 'A'.repeat(44),
    'v1:' + 'A'.repeat(42) + '=',
    'v1:' + 'A'.repeat(42) + '+',
    'V1:' + 'A'.repeat(43),
    'v-1:' + 'A'.repeat(43),
    'v1.5:' + 'A'.repeat(43),
    'v1:' + 'B'.repeat(43), // non-canonical tail bits
  ])('rejects %j', (text) => {
    expect(() => parseMasterKey(text)).toThrow(KeyError);
  });

  it('missing current fails closed with a hint naming the variable', async () => {
    for (const current of [undefined, '', '   ']) {
      const e = await loadKeyring(current === undefined ? {} : { current }).catch((x) => x);
      expect(e).toBeInstanceOf(KeyError);
      expect(e.code).toBe('missing');
      expect(e.hint).toContain('MB_MASTER_KEY');
    }
  });

  it('malformed keys never echo key material', async () => {
    const bad = 'v1:' + 'Z'.repeat(40) + 'secretish';
    const e1 = await loadKeyring({ current: bad }).catch((x) => x);
    expect(e1.code).toBe('malformed');
    const e2 = await loadKeyring({ current: K1, previous: `${K2}, ${bad}` }).catch((x) => x);
    expect(e2.code).toBe('malformed');
    expect(e2.hint).toContain('MB_MASTER_KEY_PREVIOUS');
    for (const e of [e1, e2]) {
      expect(`${e.message} ${e.hint}`).not.toContain('secretish');
      expect(`${e.message} ${e.hint}`).not.toContain(K1.slice(3));
    }
  });

  it('rejects duplicate versions across current and previous', async () => {
    expect(await code(loadKeyring({ current: K1, previous: generateMasterKey(1) }))).toBe(
      'duplicate-version',
    );
    expect(await code(loadKeyring({ current: K1, previous: `${K2},${K2}` }))).toBe('duplicate-version');
  });

  it('lists versions', async () => {
    const ring = await loadKeyring({ current: K2, previous: ` ${K1} ` });
    expect(ring.current.version).toBe(2);
    expect(ring.versions()).toEqual([1, 2]);
    expect(ring.has(1)).toBe(true);
    expect(ring.has(3)).toBe(false);
  });
});

describe('seal and unseal', () => {
  it('round trips into a Secret', async () => {
    const ring = await loadKeyring({ current: K1 });
    const sealed = await seal(ring, 'api-key-0123456789', 'crd_1');
    expect(sealed.v).toBe(1);
    expect(sealed.kv).toBe(1);
    expect(sealedVersion(sealed)).toBe(1);
    const s = await unseal(ring, sealed, 'crd_1');
    expect(s).toBeInstanceOf(Secret);
    expect(s.reveal()).toBe('api-key-0123456789');
  });

  it('uses fresh keys and ivs each time', async () => {
    const ring = await loadKeyring({ current: K1 });
    const a = await seal(ring, 'same', 'crd_1');
    const b = await seal(ring, 'same', 'crd_1');
    expect(a.ct).not.toBe(b.ct);
    expect(a.dk).not.toBe(b.dk);
    expect(a.iv).not.toBe(b.iv);
  });

  it('round-trips any string (property)', async () => {
    const ring = await loadKeyring({ current: K1 });
    await fc.assert(
      fc.asyncProperty(fc.string({ unit: 'binary' }), fc.string({ minLength: 1 }), async (text, id) => {
        const sealed = await seal(ring, text, id);
        expect((await unseal(ring, sealed, id)).reveal()).toBe(text);
      }),
      { numRuns: 60 },
    );
  });

  it('fails closed when any field is tampered', async () => {
    const ring = await loadKeyring({ current: K1, previous: K2 });
    const sealed = await seal(ring, 'secret-value', 'crd_1');
    const bad: SealedSecret[] = [
      { ...sealed, dk: flip(sealed.dk, 20) },
      { ...sealed, dk: flip(sealed.dk, 2) },
      { ...sealed, iv: flip(sealed.iv) },
      { ...sealed, ct: flip(sealed.ct, 2) },
      { ...sealed, ct: flip(sealed.ct, sealed.ct.length - 6) },
      { ...sealed, kv: 2 },
      { ...sealed, kv: 9 },
      { ...sealed, v: 2 as unknown as 1 },
      { ...sealed, ct: sealed.ct.slice(0, -4) },
      { ...sealed, iv: `${sealed.iv}AAAA` },
      { ...sealed, dk: '' },
      { ...sealed, kv: '1' as unknown as number },
    ];
    for (const b of bad) {
      const c = await code(unseal(ring, b, 'crd_1'));
      expect(c, JSON.stringify(b)).toMatch(/^(wrong-key|malformed|unknown-version)$/);
    }
    expect(await code(unseal(ring, { ...sealed, kv: 9 }, 'crd_1'))).toBe('unknown-version');
    expect(await code(unseal(ring, { ...sealed, kv: 2 }, 'crd_1'))).toBe('wrong-key');
  });

  it('refuses a sealed secret moved to another credential id', async () => {
    const ring = await loadKeyring({ current: K1 });
    const sealed = await seal(ring, 'secret-value', 'crd_1');
    expect(await code(unseal(ring, sealed, 'crd_2'))).toBe('wrong-key');
  });

  it('fails with wrong-key under a different master key of the same version', async () => {
    const ring = await loadKeyring({ current: K1 });
    const other = await loadKeyring({ current: generateMasterKey(1) });
    const sealed = await seal(ring, 'secret-value', 'crd_1');
    const e = await unseal(other, sealed, 'crd_1').catch((x) => x);
    expect(e).toBeInstanceOf(KeyError);
    expect(e.code).toBe('wrong-key');
    expect(e.hint).toContain('MB_MASTER_KEY');
  });

  it('never leaks key bytes or the secret through serialisation', async () => {
    const ring = await loadKeyring({ current: K1 });
    const keyB64 = K1.slice(3);
    const sealed = await seal(ring, 'very-secret-token-value', 'crd_1');
    const secret = await unseal(ring, sealed, 'crd_1');
    const err = await unseal(ring, { ...sealed, ct: flip(sealed.ct, 2) }, 'crd_1').catch((e) => e);
    const dump = [
      JSON.stringify(ring),
      inspect(ring),
      String(ring),
      JSON.stringify(secret),
      inspect(secret),
      JSON.stringify(err),
      inspect(err),
      String(err.stack),
    ].join('\n');
    expect(dump).not.toContain(keyB64);
    expect(dump).not.toContain('very-secret-token-value');
  });
});

describe('rewrap', () => {
  it('re-wraps only the data key, and the new key alone opens it', async () => {
    const old = await loadKeyring({ current: K1 });
    const both = await loadKeyring({ current: K2, previous: K1 });
    const only2 = await loadKeyring({ current: K2 });
    const sealed = await seal(old, 'secret-value', 'crd_1');

    expect(await code(unseal(only2, sealed, 'crd_1'))).toBe('unknown-version');
    expect((await unseal(both, sealed, 'crd_1')).reveal()).toBe('secret-value');

    const next = await rewrap(both, sealed, 'crd_1');
    expect(next.kv).toBe(2);
    expect(next.ct).toBe(sealed.ct);
    expect(next.iv).toBe(sealed.iv);
    expect(next.dk).not.toBe(sealed.dk);
    expect((await unseal(only2, next, 'crd_1')).reveal()).toBe('secret-value');
    expect(await code(unseal(old, next, 'crd_1'))).toBe('unknown-version');
  });

  it('is a copy when already current, and refuses a wrong id or unknown version', async () => {
    const ring = await loadKeyring({ current: K2, previous: K1 });
    const sealed = await seal(ring, 'x', 'crd_1');
    const copy = await rewrap(ring, sealed, 'crd_1');
    expect(copy).toEqual(sealed);
    expect(copy).not.toBe(sealed);

    const old = await seal(await loadKeyring({ current: K1 }), 'x', 'crd_1');
    expect(await code(rewrap(ring, old, 'crd_other'))).toBe('wrong-key');
    expect(await code(rewrap(await loadKeyring({ current: K2 }), old, 'crd_1'))).toBe('unknown-version');
  });
});
