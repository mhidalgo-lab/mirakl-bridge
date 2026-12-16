// SPDX-License-Identifier: Apache-2.0
// Helpers of the browser suite: who signs in at the fake provider, a watcher for console errors and CSP violations,
// and the screenshot step that writes the guide's images (only when E2E_SCREENSHOTS=1).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Page, TestInfo } from '@playwright/test';
import { expect } from '@playwright/test';

export const env = (name: string): string => {
  const v = process.env[name];
  if (v === undefined || v === '') throw new Error(`${name} is not set: run the suite through pnpm e2e.`);
  return v;
};

export const SCREENSHOT_DIR = fileURLToPath(new URL('../docs/guide/img/panel/', import.meta.url));

export interface Person {
  readonly email: string;
  readonly name: string;
}
export const ADA: Person = { email: 'ada@example.com', name: 'Ada Harbor' };
export const GRACE: Person = { email: 'grace@example.com', name: 'Grace Member' };
export const MALLORY: Person = { email: 'mallory@example.com', name: 'Mallory Stranger' };

/** Chooses who the fake provider signs in next, and how long ago they "logged in" there. */
export async function choose(person: Person, authAgeSeconds = 0): Promise<void> {
  const r = await fetch(`${env('E2E_IDP_URL')}/__person`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...person, authAgeSeconds }),
  });
  if (r.status !== 204) throw new Error(`fake idp refused the person: ${r.status}`);
}

/** A fresh browser context that behaves like the project's: same JavaScript setting, same viewport. */
export async function newContext(browser: Browser, testInfo: TestInfo): Promise<BrowserContext> {
  const use = testInfo.project.use;
  return browser.newContext({
    baseURL: env('E2E_BASE_URL'),
    ...(use.javaScriptEnabled === undefined ? {} : { javaScriptEnabled: use.javaScriptEnabled }),
    ...(use.viewport === undefined ? {} : { viewport: use.viewport }),
    locale: 'en-US',
    timezoneId: 'UTC',
    colorScheme: 'light',
    acceptDownloads: true,
  });
}

export interface Watch {
  /** Fails when the page logged an error or warning, threw, or violated the CSP. */
  expectClean(): void;
  readonly problems: string[];
}

/** Collects what a page complains about. Call `expectClean()` at the end of a test that is meant to be quiet. */
export function watch(page: Page): Watch {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`console.${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => problems.push(`requestfailed: ${r.url()}`));
  return {
    problems,
    expectClean: () => expect(problems, 'no console errors, warnings or CSP violations').toEqual([]),
  };
}

/** Signs `person` in through the provider's button. Lands wherever the panel sends a signed-in person. */
export async function signIn(page: Page, person: Person, authAgeSeconds = 0): Promise<void> {
  await choose(person, authAgeSeconds);
  await page.goto('/auth/sign-in');
  await page.getByRole('link', { name: /Harbor Lane sign-in/ }).click();
}

const PREFIXES = ['usr', 'ins', 'crd', 'wsp', 'grt', 'ses', 'idn', 'tok', 'tkn', 'aud'];

/**
 * Makes a page reproducible before it is photographed: dates become one fixed moment and generated ids become short
 * stable ones, in the order they appear. Text only; no behaviour of the page changes.
 */
export async function stabilize(page: Page): Promise<void> {
  await page.evaluate((prefixes) => {
    for (const t of document.querySelectorAll('time')) {
      const text = t.textContent ?? '';
      t.textContent = text.length > 10 ? '2026-01-15 09:30 UTC' : '2026-01-15';
    }
    // The server's address is a random loopback port: show a plain example address instead.
    const addr = /http:\/\/127\.0\.0\.1:\d+/g;
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n !== null; n = w.nextNode())
      n.textContent = (n.textContent ?? '')
        .replace(addr, 'https://bridge.harbor-lane.example')
        .replace(/\b\d+ ms\b/g, '40 ms');
    const seen = new Map<string, string>();
    const re = new RegExp(`\\b(${prefixes.join('|')})_[a-z0-9]{20,}\\b`, 'g');
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      const text = n.textContent ?? '';
      if (!re.test(text)) continue;
      re.lastIndex = 0;
      n.textContent = text.replace(re, (id, prefix: string) => {
        let s = seen.get(id);
        if (s === undefined) {
          s = `${prefix}_${String(seen.size + 1).padStart(4, '0')}harborlane`;
          seen.set(id, s);
        }
        return s;
      });
    }
  }, PREFIXES);
}

/** Writes `docs/guide/img/panel/<name>.png` when the run was started with `pnpm e2e:screenshots`; `maxHeight` keeps long pages to their top. */
export async function shoot(page: Page, name: string, maxHeight?: number): Promise<void> {
  if (process.env['E2E_SCREENSHOTS'] !== '1') return;
  await stabilize(page);
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({
    path: join(SCREENSHOT_DIR, `${name}.png`),
    fullPage: true,
    ...(maxHeight === undefined ? {} : { clip: { x: 0, y: 0, width: 1200, height: maxHeight } }),
    animations: 'disabled',
    caret: 'hide',
  });
}
