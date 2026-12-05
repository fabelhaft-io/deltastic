import { expect, test, type Page } from '@playwright/test';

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

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 740 } });

  test('the start page and every kind of result fit the width', async ({ page }) => {
    await page.goto('./');
    await expectNoHorizontalScroll(page);
    for (const [name, ready] of [
      ['Text', 'diff-scroll'],
      ['JSON', 'tree-view'],
      ['CSV', 'table-view'],
    ] as const) {
      await page.goto('./');
      await page.getByTestId('welcome').getByRole('button', { name, exact: true }).click();
      await expect(page.getByTestId(ready)).toBeVisible();
      await expectNoHorizontalScroll(page);
    }
  });
});
