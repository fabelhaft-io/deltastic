import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { writeWorkbook, type CellInput } from '../src/core/formats/xlsx/write.ts';
import { chooseFile } from './helpers.ts';

/** CSV / TSV compared as tables: summary, key suggestion, grid, change list, options, export. */

const HEADER = 'sku,name,price,stock';
const ROWS = Array.from({ length: 12 }, (_, i) => `S${i + 1},item ${i + 1},${(10 + i).toFixed(2)},${i * 3}`);

async function compareTexts(page: Page, a: string, b: string) {
  await page.goto('./');
  await page.getByLabel('Original (A)').fill(a);
  await page.getByLabel('Changed (B)').fill(b);
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByTestId('summary')).toBeVisible();
}

test('re-sorted rows with one changed cell report exactly that cell, matched by a key column', async ({ page }) => {
  const sorted = [...ROWS].reverse().map((row) => (row.startsWith('S4,') ? row.replace('13.00', '13.50') : row));
  await compareTexts(page, [HEADER, ...ROWS].join('\n'), [HEADER, ...sorted].join('\n'));

  // by position, almost every row differs: the summary suggests the key column
  const summary = page.getByTestId('summary');
  await expect(summary).toContainText('CSV (comma)');
  await expect(summary).toContainText('12 rows × 4 columns');
  const suggestion = page.getByTestId('key-suggestion');
  await expect(suggestion).toContainText('sku identifies them');
  await suggestion.getByRole('button', { name: 'Match rows by sku' }).click();

  await expect(summary).toContainText('~1 cell changed (in 1 row)');
  await expect(summary).toContainText('+0 rows added');
  await expect(summary).toContainText('−0 rows removed');
  await expect(summary).toContainText('Rows are matched by sku');
  await expect(page.getByLabel('Key columns')).toHaveValue('sku');

  const changes = page.getByTestId('table-changes');
  await expect(changes.getByRole('button', { name: /changed/ })).toHaveCount(1);
  await expect(changes).toContainText('S4');
  await expect(changes).toContainText('price');

  // the grid shows the changed row (B's row 9) with old and new value; clicking the change highlights the cell
  const grid = page.getByTestId('table-view');
  await expect(grid).toContainText('13.00→13.50');
  await changes.getByRole('button', { name: /changed/ }).click();
  await expect(grid.locator('.table-cell.current')).toHaveText('13.00→13.50');
  await expect(page.getByTestId('change-position')).toHaveText('Change 1 of 1');
});

test('shows added and removed rows and columns, and folds unchanged rows', async ({ page }) => {
  const a = [HEADER, ...ROWS].join('\n');
  const b = [
    'sku,name,price,color',
    ...ROWS.filter((_, i) => i !== 5).map((row) => `${row.slice(0, row.lastIndexOf(','))},red`),
    'S99,new,1.00,blue',
  ].join('\n');
  await compareTexts(page, a, b);
  const summary = page.getByTestId('summary');
  await page.getByLabel('Key columns').fill('sku');
  await page.getByLabel('Key columns').press('Enter');
  await expect(summary).toContainText('+1 row added');
  await expect(summary).toContainText('−1 row removed');
  await expect(summary).toContainText('+1 column added');
  await expect(summary).toContainText('−1 column removed');

  const grid = page.getByTestId('table-view');
  await expect(grid.locator('.table-head')).toContainText('− stock');
  await expect(grid.locator('.table-head')).toContainText('+ color');
  await expect(grid.locator('.table-row.removed')).toContainText('item 6');
  await expect(grid.locator('.table-row.added')).toContainText('S99');

  // the heatmap is drawn (patterns list only groups of two or more changes: here every group has one)
  await expect(page.getByTestId('table-heatmap').locator('canvas')).toBeVisible();

  // exports
  const download = page.waitForEvent('download');
  await page.getByTestId('table-export').getByRole('button', { name: 'CSV', exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('changes.csv');
  const text = await readFile(await file.path(), 'utf-8');
  expect(text).toContain('1,removed,column,,stock,,');
  expect(text).toContain('2,added,column,,color,,');
});

test('a TSV file is a table too; "as text" compares the lines', async ({ page }) => {
  await page.goto('./');
  const tsv = (rows: string[]) => Buffer.from(rows.map((row) => row.replaceAll(',', '\t')).join('\n'));
  await chooseFile(page, 'A', { name: 'a.tsv', mimeType: 'text/tab-separated-values', buffer: tsv([HEADER, ...ROWS]) });
  await chooseFile(page, 'B', {
    name: 'b.tsv',
    mimeType: 'text/tab-separated-values',
    buffer: tsv([HEADER, ...ROWS.map((row) => row.replace('item 3,', 'item three,'))]),
  });
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  const summary = page.getByTestId('summary');
  await expect(summary).toContainText('CSV (tab)');
  await expect(summary).toContainText('~1 cell changed');

  await page.getByRole('combobox', { name: /^Compare/ }).selectOption('text');
  await expect(page.getByTestId('table-view')).toHaveCount(0);
  await expect(summary).toContainText('1 modified');
});

test('Excel workbooks: sheets matched by name, each compared as a table; as text: tab-separated', async ({ page }) => {
  const prices = ROWS.map((row) => row.split(',')).map(([sku, name, price, stock]): CellInput[] => [
    sku ?? '',
    name ?? '',
    Number(price),
    Number(stock),
  ]);
  const header = HEADER.split(',');
  const a = await writeWorkbook([
    { name: 'Prices', rows: [header, ...prices] },
    { name: 'Notes', rows: [['text'], ['hello']] },
  ]);
  const b = await writeWorkbook([
    {
      name: 'Prices',
      rows: [header, ...[...prices].reverse().map((row) => (row[0] === 'S4' ? row.with(2, 13.5) : row))],
    },
    { name: 'Added', rows: [['id'], [1], [2]] },
  ]);
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  await page.goto('./');
  await chooseFile(page, 'A', { name: 'a.xlsx', mimeType: type, buffer: Buffer.from(await a.arrayBuffer()) });
  await chooseFile(page, 'B', { name: 'b.xlsx', mimeType: type, buffer: Buffer.from(await b.arrayBuffer()) });
  await page.getByRole('button', { name: 'Compare', exact: true }).click();

  const tabs = page.getByTestId('sheet-tabs');
  await expect(tabs.getByRole('tab')).toHaveText([/^Prices \d+$/, 'Notes (only in A) 1', 'Added (only in B) 2']);
  await expect(tabs.getByRole('tab', { name: /^Prices/ })).toHaveAttribute('aria-selected', 'true');
  const summary = page.getByTestId('summary');
  await expect(summary).toContainText('Excel, sheet “Prices” of 2');
  await page.getByTestId('key-suggestion').getByRole('button', { name: 'Match rows by sku' }).click();
  await expect(summary).toContainText('~1 cell changed (in 1 row)');
  await expect(page.getByTestId('table-view')).toContainText('13→13.5');
  await expect(tabs.getByRole('tab').first()).toHaveText('Prices 1');

  await tabs.getByRole('tab', { name: /^Added/ }).click();
  await expect(summary).toContainText('+2 rows added');
  await expect(summary).toContainText('no such sheet');
  // comparing again (other options) stays on the sheet
  await page.getByTestId('table-options').getByLabel('Ignore case').check();
  await expect(tabs.getByRole('tab', { name: /^Added/ })).toHaveAttribute('aria-selected', 'true');
  await expect(summary).toContainText('+2 rows added');

  await page.getByRole('combobox', { name: /^Compare/ }).selectOption('text');
  await expect(page.getByTestId('reformat-notice')).toContainText('Excel workbooks, compared as text');
  await expect(page.getByTestId('sheet-tabs')).toHaveCount(0);
  await expect(page.getByTestId('diff-scroll')).toContainText('=== Added ===');
});
