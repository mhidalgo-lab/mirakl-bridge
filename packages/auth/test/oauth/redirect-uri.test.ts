// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { redirectTarget, redirectUriMatches, validateRedirectUri } from '../../src/index.ts';

const ok = (u: string) => validateRedirectUri(u, { testMode: false }).ok;

describe('validateRedirectUri', () => {
  it('accepts the documented shapes', () => {
    for (const u of [
      'https://app.example.com/callback',
      'https://app.example.com/callback?x=1',
      'https://app.example.com:8443/cb',
      'https://app.example.com',
      'https://app.example.com/a%20b',
      'http://127.0.0.1/cb',
      'http://127.0.0.1:53682/cb',
      'http://localhost:3000/cb',
      'http://[::1]:8080/cb',
      'http://[::1]/cb',
      'com.example.app:/oauth2redirect',
      'com.example.app://callback',
      'myapp:cb',
      'cursor://anysphere.auth/callback',
    ]) {
      expect(ok(u), u).toBe(true);
    }
  });
  it('refuses the tricks', () => {
    for (const u of [
      '',
      'https://a.example@evil.test/cb',
      'https://user:pw@a.example/cb',
      'https://a.example/cb#frag',
      'https://a.example/cb#',
      'http://a.example/cb',
      'http://localhost.evil.com/cb',
      'http://127.0.0.1.evil.com/cb',
      'http://127.0.0.2/cb',
      'http://0.0.0.0/cb',
      'http://[::2]/cb',
      'http://127.0.0.1@evil.test/cb',
      'http://localhost@evil.test/cb',
      'HTTP://127.0.0.1/cb',
      'HTTPS://a.example/cb',
      'Https://a.example/cb',
      'https:a.example/cb',
      'https:/a.example/cb',
      'http:evil',
      'https:///cb',
      'https://',
      'https://a.example\\@evil.test/cb',
      'https://a.example\\cb',
      'https://a.example /cb',
      'https://a.example/c b',
      'https://a.example/cb\n',
      'https://a.example/\tcb',
      'https://a.example/cb\u0000',
      'https://a.example/\u202ecb',
      'https://é.example/cb',
      'https://a.example:0/cb',
      'https://a.example:99999/cb',
      'https://a.example:80a/cb',
      'https://a.example:/cb',
      'https://[::1]/cb',
      'https://a.example%2f@evil.test/cb',
      'https://a.example?x=1#y',
      'https://a.example.:/',
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,x',
      'file:///etc/passwd',
      'vbscript:x',
      'about:blank',
      'blob:https://a.example/x',
      'filesystem:https://a.example/x',
      'ws://a.example/x',
      'wss://a.example/x',
      'myapp:',
      '://x',
      '1app://x',
      'my app://x',
      'x'.repeat(10),
      `https://a.example/${'a'.repeat(512)}`,
    ]) {
      expect(ok(u), JSON.stringify(u)).toBe(false);
    }
  });
  it('accepts exactly 512 characters', () => {
    const u = `https://a.example/${'a'.repeat(512 - 'https://a.example/'.length)}`;
    expect(u.length).toBe(512);
    expect(ok(u)).toBe(true);
    expect(ok(`${u}a`)).toBe(false);
  });
});

describe('dangerous system handlers (S2)', () => {
  it('refuses the schemes that open an OS handler or a browser feature', () => {
    for (const u of [
      'ms-msdt:/id',
      'ms-officecmd:x',
      'MS-excel:x',
      'ms-:x',
      'search-ms:query=x',
      'search:query=x',
      'shell:startup',
      'ftp://a.example/x',
      'jar:https://a.example/x!/',
      'intent://x#Intent;end',
      'content://x/y',
      'res://x/y',
      'view-source:https://a.example/',
      'chrome://settings',
      'chrome-extension://abc/cb',
      'moz-extension://abc/cb',
      'resource://x/y',
      'smb://host/share',
      'nfs://host/x',
      'telnet://host',
      'ssh://host',
      'mailto:a@example.com',
      'tel:+15555550100',
      'sms:+15555550100',
    ]) {
      expect(ok(u), u).toBe(false);
    }
  });
  it('keeps custom app schemes working', () => {
    for (const u of [
      'cursor://anysphere.auth/callback',
      'vscode://publisher.ext/cb',
      'com.example.app:/cb',
      'myapp://cb',
      'msteams-like:x',
      'm-s:x',
    ]) {
      expect(ok(u), u).toBe(true);
    }
  });
});

describe('linear time on hostile input (CodeQL polynomial regular expression)', () => {
  it('handles a 512-character adversarial authority quickly', () => {
    const inputs = [
      `https://${'a'.repeat(500)}!`,
      `https://${'a-'.repeat(250)}!/cb`,
      `https://${'a.'.repeat(250)}:x/cb`,
      `http://${'-'.repeat(500)}/cb`,
      `https://${'a'.repeat(495)}@x/cb`,
      `http://${'1'.repeat(500)}:/cb`,
    ].map((u) => u.slice(0, 512));
    const t0 = performance.now();
    for (let i = 0; i < 200; i++)
      for (const u of inputs) {
        validateRedirectUri(u);
        redirectUriMatches(['https://a.example/cb'], u);
        redirectTarget(u);
      }
    expect(performance.now() - t0).toBeLessThan(1000);
    for (const u of inputs) expect(ok(u), u.slice(0, 30)).toBe(false);
  });
  it('still reads authorities as before', () => {
    expect(ok('https://a.example-x.com/cb')).toBe(true);
    expect(ok('https://-a.example/cb')).toBe(false);
    expect(ok('https://a.example-/cb')).toBe(false);
    expect(ok('https://a_b.example/cb')).toBe(false);
    expect(ok('http://[::1]:8080/cb')).toBe(true);
    expect(ok('http://[::2]:8080/cb')).toBe(false);
    expect(ok('http://[::1]x/cb')).toBe(false);
    expect(ok('https://a.example:/cb')).toBe(false);
    expect(ok('https://a.example:1:2/cb')).toBe(false);
  });
});

describe('redirectUriMatches', () => {
  it('compares exactly', () => {
    const reg = ['https://app.example.com/cb', 'myapp://cb'];
    expect(redirectUriMatches(reg, 'https://app.example.com/cb')).toBe(true);
    expect(redirectUriMatches(reg, 'myapp://cb')).toBe(true);
    for (const r of [
      'https://app.example.com/cb/',
      'https://app.example.com/cb?x=1',
      'https://APP.example.com/cb',
      'https://app.example.com:443/cb',
      'https://app.example.com/CB',
      'https://app.example.com/%63b',
      'https://app.example.com/cb/../cb',
      'myapp://cb/',
      'MYAPP://cb',
      '',
    ]) {
      expect(redirectUriMatches(reg, r), r).toBe(false);
    }
  });
  it('ignores the port of loopback http only', () => {
    const reg = ['http://127.0.0.1/cb', 'http://[::1]:1/cb?x=1', 'http://localhost:9/cb'];
    expect(redirectUriMatches(reg, 'http://127.0.0.1:53682/cb')).toBe(true);
    expect(redirectUriMatches(reg, 'http://127.0.0.1/cb')).toBe(true);
    expect(redirectUriMatches(reg, 'http://[::1]:4444/cb?x=1')).toBe(true);
    expect(redirectUriMatches(reg, 'http://localhost:1/cb')).toBe(true);
    // everything else still exact
    expect(redirectUriMatches(reg, 'http://127.0.0.1:53682/other')).toBe(false);
    expect(redirectUriMatches(reg, 'http://127.0.0.1:53682/cb?x=1')).toBe(false);
    expect(redirectUriMatches(reg, 'http://[::1]:4444/cb')).toBe(false);
    expect(redirectUriMatches(reg, 'http://localhost.evil.com:1/cb')).toBe(false);
    expect(redirectUriMatches(['http://127.0.0.1/cb'], 'http://localhost:1/cb')).toBe(false); // host differs
    expect(redirectUriMatches(['http://127.0.0.1/cb'], 'https://127.0.0.1:1/cb')).toBe(false);
    expect(redirectUriMatches(['https://app.example.com/cb'], 'https://app.example.com:8443/cb')).toBe(false);
    expect(redirectUriMatches(reg, 'http://127.0.0.1:0/cb')).toBe(false);
    expect(redirectUriMatches(reg, 'http://127.0.0.1:99999/cb')).toBe(false);
    expect(redirectUriMatches(reg, 'HTTP://127.0.0.1:5/cb')).toBe(false);
    expect(redirectUriMatches([], 'http://127.0.0.1:5/cb')).toBe(false);
  });
  it('never matches an invalid requested URI, even when registered the same', () => {
    expect(redirectUriMatches(['https://a.example/cb#x'], 'https://a.example/cb#x')).toBe(false);
  });
});

describe('redirectTarget', () => {
  it('describes the destination', () => {
    expect(redirectTarget('https://App.Example.com/cb')).toEqual({ kind: 'web', label: 'app.example.com' });
    expect(redirectTarget('https://app.example.com:8443/cb')).toEqual({
      kind: 'web',
      label: 'app.example.com:8443',
    });
    expect(redirectTarget('http://127.0.0.1:5000/cb')).toEqual({ kind: 'loopback', label: 'this computer' });
    expect(redirectTarget('http://[::1]/cb')).toEqual({ kind: 'loopback', label: 'this computer' });
    expect(redirectTarget('http://localhost:5000/cb')).toEqual({ kind: 'loopback', label: 'this computer' });
    expect(redirectTarget('com.example.app:/cb')).toEqual({ kind: 'native', label: 'com.example.app' });
  });
});
