import { expect, test, type Page } from '@playwright/test';

/** The analysis views (values, structure, schema, columns, moves) and how they link to patterns and the change list. */

async function compareTexts(page: Page, a: string, b: string) {
  await page.goto('./');
  await page.getByLabel('Original (A)').fill(a);
  await page.getByLabel('Changed (B)').fill(b);
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByTestId('summary')).toBeVisible();
}

const CATEGORIES = ['toys', 'books', 'games'];
const items = Array.from({ length: 30 }, (_, i) => ({
  id: i + 1,
  category: CATEGORIES[i % 3] as string,
  price: 10 + i,
}));
// prices +5 %, every toy becomes a game, element 30 moves to the front
const changed = items.map((item) => ({
  ...item,
  category: item.category === 'toys' ? 'games' : item.category,
  price: Math.round((item.price * 1.05 + Number.EPSILON) * 100) / 100,
}));
const moved = [changed[29], ...changed.slice(0, 29)];

test('tree: a pattern shows its values, a path in the schema filters the patterns and the change list', async ({
  page,
}) => {
  await compareTexts(page, JSON.stringify({ items }), JSON.stringify({ items: moved }));
  await page.getByLabel(/^Arrays/).fill('/items by id');
  await page.getByLabel(/^Arrays/).press('Enter');
  await expect(page.getByTestId('summary')).toContainText('↕1 moved');

  const analysis = page.getByTestId('analysis');
  const tabs = analysis.getByRole('tab');
  await expect(tabs).toHaveText(['Values', 'Structure', 'Schema', 'Moves']);
  // the structure first: an icicle chart
  await expect(analysis.getByRole('tab', { name: 'Structure' })).toHaveAttribute('aria-selected', 'true');
  await expect(analysis.getByTestId('icicle')).toBeVisible();

  // a numeric pattern: differences and old against new
  const patterns = page.getByTestId('tree-patterns');
  await patterns.getByRole('button', { name: /\$\.items\[\*\]\.price/ }).click();
  await expect(analysis.getByRole('tab', { name: 'Values' })).toHaveAttribute('aria-selected', 'true');
  const values = analysis.getByTestId('values-view');
  await expect(values).toContainText('$.items[*].price');
  await expect(values.getByRole('img', { name: /^Histogram of changes/ })).toBeVisible();
  await expect(values.getByRole('img', { name: /^Old against new value for 30 changes/ })).toBeVisible();
  await values.getByRole('button', { name: 'Percent' }).click();
  await expect(values.getByRole('img', { name: /%$/ })).toBeVisible();
  const list = page.getByTestId('tree-changes');
  await expect(list.locator('.pattern-chip')).toContainText('$.items[*].price');
  await expect(list.locator('.pattern-chip .count')).toHaveText('30');

  // a category pattern: flows from old to new values
  await patterns.getByRole('button', { name: /\$\.items\[\*\]\.category/ }).click();
  await values.getByText('As a table').click();
  await expect(values.getByRole('row', { name: '"toys" "games" 10' })).toBeVisible();

  // the schema: a path lists the changes below it and narrows the patterns
  await analysis.getByRole('tab', { name: 'Schema' }).click();
  const schema = analysis.getByTestId('schema-diff');
  await expect(schema.getByRole('row', { name: /price/ })).toContainText('30');
  await schema.getByRole('button', { name: 'category' }).click();
  await expect(list.locator('.pattern-chip')).toContainText('at and below $.items[*].category');
  await expect(patterns).toContainText('at and below $.items[*].category');
  await expect(patterns.getByRole('button', { name: /price/ })).toHaveCount(0);
  await expect(schema.getByRole('row', { name: /category/ })).toHaveAttribute('aria-current', 'true');
  // clearing the chip lists every change again
  await list.locator('.pattern-chip').click();
  await expect(patterns.getByRole('button', { name: /price/ })).toHaveCount(1);

  // moves: the element that went to the front
  await analysis.getByRole('tab', { name: 'Moves' }).click();
  await expect(analysis.getByTestId('moves-chart')).toContainText('1 element of $.items in another order');

  // keyboard: arrow keys switch the views
  await analysis.getByRole('tab', { name: 'Moves' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(analysis.getByRole('tab', { name: 'Values' })).toBeFocused();
  await expect(analysis.getByRole('tab', { name: 'Values' })).toHaveAttribute('aria-selected', 'true');
});

test('tree: clicking the icicle zooms into a path and lists its changes', async ({ page }) => {
  await compareTexts(page, JSON.stringify({ items, note: 'a' }), JSON.stringify({ items: changed, note: 'b' }));
  const icicle = page.getByTestId('icicle');
  const canvas = icicle.getByRole('img');
  await expect(canvas).toBeVisible();
  // the second level is `items` and `note`, items by far the widest: its left part
  const box = await canvas.boundingBox();
  if (!box) {
    throw new Error('no icicle');
  }
  await canvas.click({ position: { x: 20, y: 24 + 12 } });
  await expect(icicle.getByRole('navigation')).toContainText('items');
  await expect(page.getByTestId('tree-changes').locator('.pattern-chip')).toContainText('at and below $.items');
  // the breadcrumb zooms out again; the root lists every change
  await icicle.getByRole('button', { name: '$' }).click();
  await expect(page.getByTestId('tree-changes').locator('.pattern-chip')).toHaveCount(1);
  await expect(page.getByTestId('tree-patterns')).not.toContainText('at and below');
});

const HEADER = 'id,category,price,stock';
const ROWS = Array.from({ length: 20 }, (_, i) => `R${i + 1},${CATEGORIES[i % 3]},${(10 + i).toFixed(2)},${i}`);

test('table: column statistics, a column’s values, the heatmap and rows in another order', async ({ page }) => {
  const b = ROWS.map((row) => {
    const [id, category, price, stock] = row.split(',') as [string, string, string, string];
    return [id, category === 'toys' ? 'games' : category, (Number(price) * 1.1).toFixed(2), stock].join(',');
  });
  const resorted = [b[5], ...b.slice(0, 5), ...b.slice(6)] as string[];
  await compareTexts(page, [HEADER, ...ROWS].join('\n'), [HEADER, ...resorted].join('\n'));
  await page.getByTestId('key-suggestion').getByRole('button', { name: 'Match rows by id' }).click();
  await expect(page.getByTestId('summary')).toContainText('Rows are matched by id');

  const analysis = page.getByTestId('analysis');
  await expect(analysis.getByRole('tab')).toHaveText(['Values', 'Columns', 'Moves']);
  const stats = analysis.getByTestId('column-stats');
  await expect(stats.getByRole('row', { name: /^price/ })).toContainText('number');
  await expect(stats.getByRole('row', { name: /^stock/ })).toContainText('100 %');
  await expect(stats.getByRole('row', { name: /^id key/ })).toBeVisible();

  // a column: its changed cells, their differences
  await stats.getByRole('button', { name: 'price' }).click();
  const values = analysis.getByTestId('values-view');
  await expect(values).toContainText('price');
  await expect(values.getByRole('img', { name: /^Old against new value for 20 changes/ })).toBeVisible();
  await expect(page.getByTestId('table-changes').locator('.pattern-chip')).toContainText('price');

  // the heatmap: a click on the category stripe chooses that column
  const heatmap = page.getByTestId('table-heatmap').getByRole('img');
  const box = await heatmap.boundingBox();
  if (!box) {
    throw new Error('no heatmap');
  }
  const columnWidth = (box.width - 16) / 4;
  await heatmap.click({ position: { x: 16 + columnWidth * 1.5, y: 2 } });
  await expect(values).toContainText('category');
  await expect(values.getByRole('img', { name: /flowing/ })).toBeVisible();

  await analysis.getByRole('tab', { name: 'Moves' }).click();
  await expect(analysis.getByTestId('moves-chart')).toContainText('1 row in another order (of 20 rows in both tables)');
});
