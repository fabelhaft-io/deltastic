import { expect, test, type Page } from '@playwright/test';
import { OFFICIAL } from './helpers.ts';

/** The empty page: what the tool does, examples to try, and a layout that fits a phone. */

/** The page is not wider than the window: nothing to scroll sideways. */
async function expectNoHorizontalScroll(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(scroll).toBeLessThanOrEqual(client);
}

test('the empty page explains the tool and goes away once there is something to compare', async ({ page }) => {
  await page.goto('./');
  const welcome = page.getByTestId('welcome');
  await expect(welcome).toBeVisible();
  await expect(page.locator('.app-header')).not.toHaveClass(/compact/);
  await page.getByLabel('Original (A)').fill('x');
  await expect(welcome).toBeHidden();
  await page.getByLabel('Original (A)').fill('');
  await expect(welcome).toBeVisible();
});

for (const [name, ready] of [
  ['Text', 'diff-scroll'],
  ['JSON', 'tree-view'],
  ['CSV', 'table-view'],
  ['XML', 'tree-view'],
] as const) {
  test(`the ${name} example fills both sides and compares them`, async ({ page }) => {
    await page.goto('./');
    await page.getByTestId('welcome').getByRole('button', { name, exact: true }).click();
    await expect(page.getByTestId(ready)).toBeVisible();
    await expect(page.getByLabel('Original (A)')).not.toHaveValue('');
    await expect(page.getByLabel('Changed (B)')).not.toHaveValue('');
    await expect(page.getByTestId('welcome')).toBeHidden();
    // a result is shown: the header makes room for it
    await expect(page.locator('.app-header')).toHaveClass(/compact/);
  });
}

test('the XML example suggests matching the books by @id, and then shows only what changed', async ({ page }) => {
  await page.goto('./');
  await page.getByTestId('welcome').getByRole('button', { name: 'XML', exact: true }).click();
  const summary = page.getByTestId('summary');
  await expect(summary).toContainText('pasted text (A) · XML');
  await summary.getByRole('button', { name: 'Match by @id' }).click();
  // one book added, one removed, a price, a language and the date changed
  await expect(summary).toContainText('~3 changed');
  await expect(summary).toContainText('+1 added');
  await expect(summary).toContainText('−1 removed');
});

/**
 * Wider fonts than Windows has, close to Linux's DejaVu Sans / DejaVu Sans Mono: layouts that fit only with Segoe UI
 * and Consolas fail here too, not only in CI. The style is added by the test, so the page's CSP is bypassed.
 */
const WIDE_FONTS = ':root { --sans: Verdana, sans-serif !important; --mono: "Courier New", monospace !important; }';

for (const fonts of ['system', 'wide'] as const) {
  test.describe(`on a phone (${fonts} fonts)`, () => {
    test.use({ viewport: { width: 375, height: 740 }, bypassCSP: fonts === 'wide' });

    test('the start page and every kind of result fit the width', async ({ page }) => {
      const open = async () => {
        await page.goto('./');
        if (fonts === 'wide') {
          await page.addStyleTag({ content: WIDE_FONTS });
        }
      };
      await open();
      await expectNoHorizontalScroll(page);
      for (const [name, ready] of [
        ['Text', 'diff-scroll'],
        ['JSON', 'tree-view'],
        ['CSV', 'table-view'],
        ['XML', 'tree-view'],
      ] as const) {
        await open();
        await page.getByTestId('welcome').getByRole('button', { name, exact: true }).click();
        await expect(page.getByTestId(ready)).toBeVisible();
        await expectNoHorizontalScroll(page);
      }

      // a table with many columns: the heatmap narrows its columns (and scrolls on its own beyond 2 px each)
      for (const columns of [24, 400]) {
        await open();
        const table = (value: string) =>
          [
            Array.from({ length: columns }, (_, i) => `c${i}`).join(','),
            ...Array.from({ length: 5 }, (_, row) =>
              Array.from({ length: columns }, (_, i) => (i % 3 === 0 ? `${value}${row}` : `${row}.${i}`)).join(','),
            ),
          ].join('\n');
        await page.getByLabel('Original (A)').fill(table('a'));
        await page.getByLabel('Changed (B)').fill(table('b'));
        await page.getByRole('button', { name: 'Compare', exact: true }).click();
        await expect(page.getByTestId('table-heatmap').getByRole('img')).toBeVisible();
        await expectNoHorizontalScroll(page);
      }
    });
  });
}

test('the main button compares, and clears once the result shows the current inputs', async ({ page }) => {
  await page.goto('./');
  const main = page.locator('.actions button');
  await expect(main).toHaveText('Compare');
  await expect(main).toBeDisabled();
  await page.getByTestId('welcome').getByRole('button', { name: 'Text', exact: true }).click();
  await expect(page.getByTestId('diff-scroll')).toBeVisible();
  await expect(main).toHaveText('Clear');

  // changed input: the result is out of date, the button compares again
  await page.getByLabel('Changed (B)').fill('something else\n');
  await expect(main).toHaveText('Compare');
  await main.click();
  await expect(page.getByTestId('summary')).toContainText('removed');
  await expect(main).toHaveText('Clear');

  // clear: both sides and the result are gone, the empty page is back
  await main.click();
  await expect(page.getByTestId('welcome')).toBeVisible();
  await expect(page.getByLabel('Original (A)')).toHaveValue('');
  await expect(page.getByLabel('Changed (B)')).toHaveValue('');
  await expect(page.getByTestId('summary')).toHaveCount(0);
  await expect(main).toHaveText('Compare');
  await expect(page.locator('.app-header')).not.toHaveClass(/compact/);
});

test.describe('light / dark toggle', () => {
  test.use({ colorScheme: 'dark' });

  test('follows the system until chosen, switches at once and keeps the choice', async ({ page }) => {
    await page.goto('./');
    const html = page.locator('html');
    const background = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
    await expect(html).toHaveAttribute('data-theme', 'dark');
    const dark = await background();

    await page.getByRole('button', { name: 'Switch to light mode' }).click();
    await expect(html).toHaveAttribute('data-theme', 'light');
    expect(await background()).not.toBe(dark);

    // kept across visits, even against the system
    await page.reload();
    await expect(html).toHaveAttribute('data-theme', 'light');
    await page.getByRole('button', { name: 'Switch to dark mode' }).click();
    await expect(html).toHaveAttribute('data-theme', 'dark');
  });

  test('a system change is followed while nothing is chosen', async ({ page }) => {
    await page.goto('./');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });
});

test('emptying one side drops the result; the other side stays and Compare works again', async ({ page }) => {
  await page.goto('./');
  const main = page.locator('.actions button');
  await page.getByTestId('welcome').getByRole('button', { name: 'Text', exact: true }).click();
  await expect(page.getByTestId('diff-scroll')).toBeVisible();

  // "Clear text" of side B
  await page.getByRole('button', { name: 'Clear text' }).nth(1).click();
  await expect(page.getByLabel('Changed (B)')).toHaveValue('');
  await expect(page.getByLabel('Original (A)')).not.toHaveValue('');
  await expect(page.getByTestId('summary')).toHaveCount(0);
  await expect(main).toHaveText('Compare');
  await expect(main).toBeDisabled();

  await page.getByLabel('Changed (B)').fill('# server settings\n');
  await expect(main).toBeEnabled();
  await main.click();
  await expect(page.getByTestId('summary')).toBeVisible();
  await expect(main).toHaveText('Clear');

  // both sides emptied by hand: the empty page is back
  await page.getByRole('button', { name: 'Clear text' }).first().click();
  await page.getByRole('button', { name: 'Clear text' }).first().click();
  await expect(page.getByTestId('welcome')).toBeVisible();
});

test('the headline starts over: empty sides, no result, default options', async ({ page }) => {
  await page.goto('./');
  await page.getByTestId('welcome').getByRole('button', { name: 'Text', exact: true }).click();
  await expect(page.getByTestId('summary')).toBeVisible();
  await page.getByLabel('Ignore case').first().check();

  await page.getByRole('link', { name: 'deltastic', exact: true }).click();
  await expect(page.getByTestId('welcome')).toBeVisible();
  await expect(page.getByLabel('Original (A)')).toHaveValue('');
  await expect(page.getByLabel('Changed (B)')).toHaveValue('');
  await expect(page.getByTestId('summary')).toHaveCount(0);
  await expect(page.getByLabel('Ignore case').first()).not.toBeChecked();
  await expect(page.locator('.app-header')).not.toHaveClass(/compact/);
});

test('the GitHub link opens in a new tab, without access to this page', async ({ page }) => {
  await page.goto('./');
  const link = page.getByRole('link', { name: 'github.com/fabelhaft-io/deltastic (opens in a new tab)' });
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
});

test('"More from fabelhaft" links the overview of the other tools, in a new tab: a red button below the links', async ({
  page,
}) => {
  await page.goto('./');
  const footer = page.getByRole('contentinfo');
  const link = footer.getByRole('link', { name: 'More from fabelhaft (opens in a new tab)' });
  const licenses = footer.getByRole('link', { name: 'Licenses', exact: true });
  await expect(link).toHaveAttribute('href', 'https://fabelhaft-io.github.io/overview/');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 740 });
    await expect(link).toHaveCSS('background-color', 'rgb(201, 76, 76)');
    const button = await link.boundingBox();
    const box = await footer.boundingBox();
    const above = await licenses.boundingBox();
    // below the links, at the footer's left edge
    expect(button?.y).toBeGreaterThan((above?.y ?? 0) + (above?.height ?? 0));
    expect(button?.x).toBeCloseTo(box?.x ?? 0, 0);
    if (width === 375) {
      // on a small screen as wide as the page
      expect(button?.width).toBeCloseTo(box?.width ?? 0, 0);
    } else {
      // on a wide one as wide as its text
      expect(button?.width).toBeLessThan(300);
    }
  }
});

test('any other build has no imprint, privacy policy or support link, and none of the operator data', async ({
  page,
  request,
}) => {
  test.skip(OFFICIAL, 'only for builds other than the official one');
  await page.goto('./');
  const footer = page.getByRole('contentinfo');
  await expect(footer.getByRole('link', { name: 'Licenses', exact: true })).toBeVisible();
  await expect(footer.getByRole('link', { name: 'Imprint', exact: true })).toHaveCount(0);
  await expect(footer.getByRole('link', { name: 'Privacy', exact: true })).toHaveCount(0);
  await expect(footer.getByRole('link', { name: /coffee/ })).toHaveCount(0);
  await expect(page.getByRole('banner').getByRole('link', { name: /Support/ })).toHaveCount(0);
  // the routes lead to the comparison
  for (const route of ['imprint', 'privacy']) {
    await page.goto(`./#/${route}`);
    await expect(page.getByTestId('welcome')).toBeVisible();
  }
  // not hidden, but not in the build at all
  const scripts = await page
    .locator('script[src]')
    .evaluateAll((elements) => elements.map((element) => (element as HTMLScriptElement).src));
  expect(scripts.length).toBeGreaterThan(0);
  for (const src of scripts) {
    const code = await (await request.get(src)).text();
    expect(code).not.toContain('Hoyerswerda');
    expect(code).not.toContain('deltastic@fabelhaft.io');
    expect(code).not.toContain('ko-fi.com');
  }
});

test('the header and the footer link Ko-fi to support the project, in a new tab', async ({ page }) => {
  test.skip(!OFFICIAL, 'only in the official build');
  await page.goto('./');
  for (const link of [
    page.getByRole('banner').getByRole('link', { name: 'Support deltastic on Ko-fi (opens in a new tab)' }),
    page.getByRole('contentinfo').getByRole('link', { name: 'Buy me a coffee (opens in a new tab)' }),
  ]) {
    await expect(link).toHaveAttribute('href', 'https://ko-fi.com/lucasbrandenburg');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }
});

test('the footer links the imprint, in English and German, with the address and a mail link', async ({ page }) => {
  test.skip(!OFFICIAL, 'only in the official build');
  await page.goto('./');
  await page.getByRole('contentinfo').getByRole('link', { name: 'Imprint', exact: true }).click();
  await expect(page).toHaveURL(/#\/imprint$/);
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('Imprint (Impressum)');
  for (const [lang, heading, country] of [
    ['en', 'Information according to § 5 DDG (German Digital Services Act)', 'Germany'],
    ['de', 'Angaben gemäß § 5 DDG', 'Deutschland'],
  ] as const) {
    const version = page.locator(`.legal [lang="${lang}"]`);
    await expect(version.getByRole('heading', { name: heading })).toBeVisible();
    await expect(version.locator('address')).toContainText('02977 Hoyerswerda');
    await expect(version.locator('address')).toContainText(country);
    await expect(version.getByRole('link', { name: 'deltastic@fabelhaft.io' })).toHaveAttribute(
      'href',
      'mailto:deltastic@fabelhaft.io',
    );
  }
  await page.getByRole('link', { name: 'Back to the comparison' }).click();
  await expect(page.getByTestId('welcome')).toBeVisible();
});

test('the footer links the privacy policy, in English and German: the controller, and what stays in the browser', async ({
  page,
}) => {
  test.skip(!OFFICIAL, 'only in the official build');
  await page.goto('./');
  await page.getByRole('contentinfo').getByRole('link', { name: 'Privacy', exact: true }).click();
  await expect(page).toHaveURL(/#\/privacy$/);
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('Privacy policy (Datenschutzerklärung)');
  for (const [lang, hosting, local] of [
    ['en', 'Hosting and server log files', 'processed only in your browser'],
    ['de', 'Hosting und Server-Logfiles', 'ausschließlich in Ihrem Browser verarbeitet'],
  ] as const) {
    const version = page.locator(`.legal [lang="${lang}"]`);
    await expect(version.locator('address')).toContainText('Lucas Brandenburg');
    await expect(version.getByRole('heading', { name: hosting })).toBeVisible();
    await expect(version.getByText(local)).toBeVisible();
  }
  // both versions have the same sections
  const sections = (lang: string) => page.locator(`.legal [lang="${lang}"] h4`).count();
  expect(await sections('en')).toBe(await sections('de'));
});
