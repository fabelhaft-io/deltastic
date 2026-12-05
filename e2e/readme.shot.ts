import { expect, test, type Page } from '@playwright/test';

/** The README screenshots (`npm run screenshots`), from synthetic data. */

const OUT = 'docs/screenshots';

async function compareTexts(page: Page, a: string, b: string) {
  await page.goto('./');
  await page.getByLabel('Original (A)').fill(a);
  await page.getByLabel('Changed (B)').fill(b);
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByTestId('summary')).toBeVisible();
}

const result = (page: Page) => page.locator('section[aria-label="Result"]');

const PRODUCTS = Array.from({ length: 40 }, (_, i) => ({
  sku: `P-${1000 + i}`,
  name: `${['Puzzle', 'Board game', 'Card game', 'Kit'][i % 4]} ${i + 1}`,
  price: Math.round((9.99 + i * 2.5) * 100) / 100,
  category: i % 5 === 0 ? 'toys' : 'games',
}));

test('text', async ({ page }) => {
  const a = [
    'server:',
    '  host: localhost',
    '  port: 8080',
    '  timeout: 30',
    'logging:',
    '  level: info',
    '  file: app.log',
    'features:',
    '  - search',
    '  - export',
  ].join('\n');
  const b = a
    .replace('port: 8080', 'port: 9090')
    .replace('level: info', 'level: debug')
    .replace('  - export', '  - export\n  - import');
  await compareTexts(page, a, b);
  await expect(page.getByTestId('diff-scroll')).toContainText('9090');
  await result(page).screenshot({ path: `${OUT}/text.png` });
});

test('tree', async ({ page }) => {
  const a = JSON.stringify({ currency: 'EUR', products: PRODUCTS.slice(0, 12) }, null, 2);
  const changed = PRODUCTS.slice(0, 12).map((product) => ({
    ...product,
    price: Math.round(product.price * 105) / 100,
    category: product.category === 'toys' ? 'games' : product.category,
  }));
  const b = JSON.stringify({ currency: 'EUR', products: changed.filter((_, i) => i !== 7) }, null, 2);
  await compareTexts(page, a, b);
  const suggestion = page.getByTestId('key-suggestion');
  if (await suggestion.isVisible()) {
    await suggestion.getByRole('button').first().click();
  }
  await expect(page.getByTestId('tree-view')).toBeVisible();
  await expect(page.getByText('all +5.0 %').first()).toBeVisible();
  await result(page).screenshot({ path: `${OUT}/tree.png` });
});

test('table', async ({ page }) => {
  const csv = (rows: typeof PRODUCTS) =>
    ['sku,name,price,category', ...rows.map((p) => `${p.sku},${p.name},${p.price.toFixed(2)},${p.category}`)].join(
      '\n',
    );
  const b = PRODUCTS.map((product) =>
    product.sku === 'P-1007'
      ? { ...product, price: 29.99 }
      : product.sku === 'P-1013'
        ? { ...product, name: 'Kit 14 (new)' }
        : product,
  )
    .filter((product) => product.sku !== 'P-1021')
    .concat([{ sku: 'P-2000', name: 'Puzzle 41', price: 12.5, category: 'games' }])
    .reverse();
  await compareTexts(page, csv(PRODUCTS), csv(b));
  await page.getByTestId('key-suggestion').getByRole('button', { name: 'Match rows by sku' }).click();
  await expect(page.getByTestId('summary')).toContainText('Rows are matched by sku');
  await expect(page.getByTestId('table-view')).toContainText('29.99');
  await result(page).screenshot({ path: `${OUT}/table.png` });
});
