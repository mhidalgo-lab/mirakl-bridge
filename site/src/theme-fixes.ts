// SPDX-License-Identifier: Apache-2.0
// What the theme's pages need and no option gives.

const BUTTON = /<button data-open-modal[\s\S]*?<\/button>/;

/**
 * The search button shows "Search Ctrl K" and is named "Search", which axe reports (WCAG 2.5.3: the name holds the
 * visible text). It is named as it reads, and the drawn parts are spaced so that they read as words; in a flex box
 * the spaces take no room. A new theme that writes the button otherwise stops the build.
 */
export function nameSearchButton(html: string): string {
  if (!html.includes('data-open-modal')) return html;
  const button = BUTTON.exec(html)?.[0];
  if (button === undefined || !button.includes(' aria-label="Search"'))
    throw new Error('the search button of the theme changed: see site/src/theme-fixes.ts');
  const named = button
    .replace(' aria-label="Search"', ' aria-label="Search Ctrl K"')
    .replace(/(<\/span>|<\/kbd>)(<kbd)/g, '$1 $2');
  return html.replace(button, () => named);
}
