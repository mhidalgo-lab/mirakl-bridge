// SPDX-License-Identifier: Apache-2.0
// The checks that need a browser: axe on representative pages in both themes, nothing fetched from elsewhere and no
// policy violation, the local search, and a budget of bytes and requests per page (deterministic, unlike a timing).
import AxeBuilder from '@axe-core/playwright';
import { type Browser, type BrowserContext, chromium, type Page } from '@playwright/test';

/** One of each kind of page, and the two addresses of a section's index. */
export const PAGES: readonly string[] = [
  '',
  'guide/configuration.html',
  'guide/admin-panel.html',
  'tools/',
  'tools/get_order.html',
  'tools/update_offers.html',
  'cli/admin.html',
  'security.html',
  'adr/0024-opt-in-writes.html',
];

/**
 * The most a page may cost on a first visit, uncompressed: everything but images, the images (the admin panel guide
 * has six screenshots, counted as if all were scrolled to), and the number of requests other than for images. Raise
 * a number only with the reason in the commit.
 */
export const BUDGET = { bytes: 500_000, imageBytes: 800_000, requests: 16 } as const;

const VIEWPORTS = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } } as const;

interface Watched {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly problems: string[];
}

async function open(
  browser: Browser,
  base: string,
  theme: 'light' | 'dark',
  viewport: keyof typeof VIEWPORTS,
): Promise<Watched> {
  const context = await browser.newContext({
    viewport: VIEWPORTS[viewport],
    colorScheme: theme,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`script error: ${e.message}`));
  page.on('request', (r) => {
    const url = r.url();
    if (!url.startsWith('data:') && new URL(url).origin !== new URL(base).origin)
      problems.push(`request to another origin: ${url}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`);
  });
  return { context, page, problems };
}

async function axe(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  return violations.map(
    (v) =>
      `axe ${v.id}: ${v.help}: ${v.nodes
        .slice(0, 3)
        .map((n) => n.target.join(' '))
        .join(' | ')}`,
  );
}

async function inParallel<T>(
  items: readonly T[],
  width: number,
  run: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: width }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item);
    }),
  );
}

async function accessibility(browser: Browser, base: string, failures: string[]): Promise<void> {
  const cases = (['light', 'dark'] as const).flatMap((theme) =>
    (['desktop', 'phone'] as const).flatMap((viewport) => PAGES.map((path) => ({ theme, viewport, path }))),
  );
  await inParallel(cases, 3, async ({ theme, viewport, path }) => {
    const { context, page, problems } = await open(browser, base, theme, viewport);
    await page.goto(base + path, { waitUntil: 'networkidle' });
    const applied = await page.evaluate(() => document.documentElement.dataset['theme']);
    if (applied !== theme) problems.push(`the ${theme} theme is not applied`);
    for (const found of [...problems, ...(await axe(page))])
      failures.push(`/${path} (${theme}, ${viewport}): ${found}`);
    await context.close();
  });
}

async function search(browser: Browser, base: string, failures: string[]): Promise<void> {
  for (const theme of ['light', 'dark'] as const) {
    for (const viewport of ['desktop', 'phone'] as const) {
      const { context, page, problems } = await open(browser, base, theme, viewport);
      try {
        await page.goto(base, { waitUntil: 'networkidle' });
        await page.locator('button[data-open-modal]').click();
        await page.locator('#starlight__search input').fill('get_order');
        await page.locator('.pagefind-ui__result').first().waitFor({ timeout: 10_000 });
        problems.push(...(await axe(page)));
      } catch (error) {
        problems.push(`the search does not answer: ${(error as Error).message}`);
      }
      for (const found of problems) failures.push(`search (${theme}, ${viewport}): ${found}`);
      await context.close();
    }
  }
}

async function budget(browser: Browser, base: string, failures: string[]): Promise<string[]> {
  const report = new Map<string, string>();
  await inParallel(PAGES, 3, async (path) => {
    const { context, page } = await open(browser, base, 'light', 'desktop');
    const sizes: Promise<{ image: boolean; bytes: number }>[] = [];
    page.on('requestfinished', (r) => {
      sizes.push(r.sizes().then((s) => ({ image: r.resourceType() === 'image', bytes: s.responseBodySize })));
    });
    await page.goto(base + path, { waitUntil: 'networkidle' });
    // The search loads when the browser is next idle: waited for, so that it is always counted.
    await page.locator('#starlight__search input').waitFor({ state: 'attached' });
    // The theme loads images as they are scrolled to; the budget is of the whole page.
    await page.evaluate(() =>
      Promise.all(
        [...document.images].map((image) => {
          image.loading = 'eager';
          return image.decode();
        }),
      ),
    );
    await page.waitForLoadState('networkidle');
    const done = await Promise.all(sizes);
    const total = (image: boolean) => done.filter((d) => d.image === image).reduce((a, d) => a + d.bytes, 0);
    const measured = {
      bytes: total(false),
      imageBytes: total(true),
      requests: done.filter((d) => !d.image).length,
    };
    report.set(
      path,
      `/${path}: ${measured.bytes} bytes, ${measured.imageBytes} of images, ${measured.requests} requests`,
    );
    for (const key of ['bytes', 'imageBytes', 'requests'] as const)
      if (measured[key] > BUDGET[key])
        failures.push(`/${path}: ${key} ${measured[key]}, the budget is ${BUDGET[key]}`);
    await context.close();
  });
  return PAGES.map((path) => report.get(path) as string);
}

export async function browserChecks(base: string): Promise<{ failures: string[]; report: string[] }> {
  const browser = await chromium.launch();
  const failures: string[] = [];
  try {
    const [report] = await Promise.all([
      budget(browser, base, failures),
      accessibility(browser, base, failures),
      search(browser, base, failures),
    ]);
    return { failures, report };
  } finally {
    await browser.close();
  }
}
