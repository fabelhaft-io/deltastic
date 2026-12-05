import { writeFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { chooseFile } from './helpers.ts';

/** The text diff end to end: summary, side by side / unified, folding, navigation, line detail, windowing. */

const lines = (count: number, line: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => line(i)).join('\n') + '\n';

async function compare(page: Page, a: string, b: string) {
  const file = (name: string, text: string) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
  await page.goto('./');
  await chooseFile(page, 'A', file('a.txt', a));
  await chooseFile(page, 'B', file('b.txt', b));
  await page.getByRole('button', { name: 'Compare' }).click();
  await expect(page.getByTestId('summary')).toBeVisible();
}

const A = lines(100, (i) => `line ${i + 1}`);
const B = A.replace('line 10\n', 'line ten\n').replace('line 50\n', '').replace('line 90\n', 'line 90\nextra\n');

test('shows the summary and the changed lines with context', async ({ page }) => {
  await compare(page, A, B);
  const summary = page.getByTestId('summary');
  await expect(summary).toContainText('−1 removed');
  await expect(summary).toContainText('+1 added');
  await expect(summary).toContainText('~1 modified');
  await expect(summary).toContainText('in 3 changes');

  const diff = page.getByTestId('diff-scroll');
  await expect(diff).toContainText('line ten');
  await expect(diff.locator('mark.word').first()).toHaveText(/10|ten/);
  // folded: line 30 is far from every change
  await expect(diff.locator('.text', { hasText: /^line 30$/ })).toHaveCount(0);
  // line 7 is context of the change at line 10, shown on both sides
  await expect(diff.locator('.text', { hasText: /^line 7$/ })).toHaveCount(2);
  await expect(diff.getByRole('button', { name: /unchanged lines/ }).first()).toBeVisible();
});

test('expands a fold and shows all lines', async ({ page }) => {
  await compare(page, A, B);
  const diff = page.getByTestId('diff-scroll');
  const rowsBefore = await diff.locator('.row').count();
  await diff
    .getByRole('button', { name: /unchanged lines/ })
    .first()
    .click();
  await expect.poll(() => diff.locator('.row').count()).toBeGreaterThan(rowsBefore);

  await page.getByLabel('Show all lines').check();
  await expect(diff.getByRole('button', { name: /unchanged lines/ })).toHaveCount(0);
});

test('switches between side by side and unified', async ({ page }) => {
  await compare(page, A, B);
  const diff = page.getByTestId('diff-scroll');
  await expect(diff).toHaveClass(/split/);
  await page.getByRole('button', { name: 'Unified' }).click();
  await expect(diff).toHaveClass(/unified/);
  // unified shows a modified line twice: removed, then added
  await expect(diff.locator('.row', { hasText: 'line 10' })).toHaveCount(1);
  await expect(diff.locator('.row', { hasText: 'line ten' })).toHaveCount(1);
});

test('navigates between changes with buttons and keys', async ({ page }) => {
  await compare(page, A, B);
  const position = page.getByTestId('change-position');
  await expect(position).toHaveText('3 changes');
  await page.getByRole('button', { name: 'Next change' }).click();
  await expect(position).toHaveText('Change 1 of 3');
  await page.keyboard.press('n');
  await expect(position).toHaveText('Change 2 of 3');
  await page.keyboard.press('n');
  await expect(position).toHaveText('Change 3 of 3');
  await page.keyboard.press('p');
  await expect(position).toHaveText('Change 2 of 3');
});

test('shows the full text of a long line in the detail panel', async ({ page }) => {
  const long = 'word '.repeat(600);
  await compare(page, `short\n${long}end\n`, `short\n${long}END\n`);
  const diff = page.getByTestId('diff-scroll');
  await expect(diff.locator('.cut').first()).toBeVisible();
  await diff.locator('.row.line', { hasText: 'word' }).first().click();
  const detail = page.getByTestId('line-detail');
  await expect(detail).toContainText('A, line 2');
  await expect(detail.locator('mark.word.side-b')).toHaveText('END');
});

test('renders only the visible rows of a large diff', async ({ page }) => {
  const big = lines(200_000, (i) => `row ${i}`);
  const changed = big.replace('row 150000\n', 'row 150000 changed\n');
  await compare(page, big, changed);
  await page.getByLabel('Show all lines').check();
  const diff = page.getByTestId('diff-scroll');
  await expect(diff).toContainText('row 0');
  expect(await diff.locator('.row').count()).toBeLessThan(200);

  await page.getByRole('button', { name: 'Next change' }).click();
  await expect(page.getByTestId('change-position')).toHaveText('Change 1 of 1');
  await expect(diff).toContainText('row 150000 changed');
  expect(await diff.locator('.row').count()).toBeLessThan(200);
});

test('searches both files and expands folds to show hits', async ({ page }) => {
  await compare(page, A, B);
  const search = page.getByLabel('Search in both files');
  await search.fill('LINE 3');
  const status = page.getByTestId('search-status');
  // line 3, line 30-39: unchanged lines count once
  await expect(status).toHaveText('11 matches');
  await search.press('Enter');
  await expect(status).toHaveText('1 of 11');
  // line 3 was folded away: the fold opens
  const diff = page.getByTestId('diff-scroll');
  await expect(diff.locator('.current-hit mark.hit').first()).toHaveText('line 3');
  await search.press('Enter');
  await expect(status).toHaveText('2 of 11');
  await expect(diff.locator('.current-hit').first()).toHaveText('line 30');
  await search.press('Shift+Enter');
  await search.press('Shift+Enter');
  await expect(status).toHaveText('11 of 11');

  await page.getByLabel('Aa').check();
  await expect(status).toHaveText('No matches');
});

test('moves the cursor with the keyboard, opens folds and the line detail', async ({ page }) => {
  await compare(page, A, B);
  const diff = page.getByTestId('diff-scroll');
  await diff.focus();
  await page.keyboard.press('ArrowDown');
  // the first row is a fold
  await expect(diff.locator('.row.cursor')).toHaveClass(/fold/);
  await page.keyboard.press('Enter');
  await expect(diff.locator('.row.cursor')).toContainText('line 1');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('line-detail')).toContainText('A, line 2');
  // the detail follows the cursor
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('line-detail')).toContainText('A, line 3');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('line-detail')).toHaveCount(0);
  await page.keyboard.press('End');
  await expect(diff.locator('.row.cursor')).toBeVisible();
});

test('scrolls long lines horizontally', async ({ page }) => {
  const long = `${'x'.repeat(400)} END`;
  await compare(page, `a\n${long}\nb\n`, `a\n${long}\nc\n`);
  const hscroll = page.getByTestId('diff-hscroll');
  await expect(hscroll).toBeVisible();
  const cell = page.getByTestId('diff-scroll').locator('.text.side-a', { hasText: 'END' });
  const end = cell.locator('.content');
  const visible = async () => {
    const [cellBox, endBox] = [await cell.boundingBox(), await end.boundingBox()];
    return cellBox !== null && endBox !== null && endBox.x + endBox.width <= cellBox.x + cellBox.width + 1;
  };
  expect(await visible()).toBe(false);
  await hscroll.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  await expect.poll(visible).toBe(true);
});

test('lists the changed values and jumps to a change', async ({ page }) => {
  await compare(page, A, B);
  const list = page.getByTestId('changes-list');
  const rows = list.locator('button.change-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).locator('.side-a mark.word')).toHaveText('10');
  await expect(rows.nth(0).locator('.side-b mark.word')).toHaveText('ten');
  await expect(rows.nth(0).locator('.kind')).toHaveText('~ modified');
  await expect(rows.nth(1).locator('.kind')).toHaveText('− removed');
  await expect(rows.nth(2).locator('.kind')).toHaveText('+ added');
  await rows.nth(2).click();
  await expect(page.getByTestId('change-position')).toHaveText('Change 3 of 3');
  await expect(rows.nth(2)).toHaveClass(/current/);
  await expect(page.getByTestId('diff-scroll').locator('.row.cursor')).toContainText('extra');

  // filter by kind: the numbers stay those of the full list
  await list.getByRole('button', { name: /Removed/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first().locator('.number')).toHaveText('2');
  await expect(rows.first()).toContainText('line 50');
  await expect(list.getByRole('button', { name: /Modified/ })).toContainText('1');
});

test('takes text or a file in one box, keeping the text while a file is chosen', async ({ page }) => {
  await page.goto('./');
  const slotA = page.getByTestId('slot-A');
  // one box: type or paste text ...
  await page.getByLabel('Original (A)').fill('typed\ntext\n');
  await expect(slotA).toContainText('2 lines');
  // ... or take a file instead
  await chooseFile(page, 'A', { name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('one\ntwo\n') });
  await expect(slotA).toContainText('a.txt');
  await expect(page.getByLabel('Original (A)')).toHaveCount(0);
  await slotA.getByRole('button', { name: 'Remove file' }).click();
  await expect(page.getByLabel('Original (A)')).toHaveValue('typed\ntext\n');

  await page.getByLabel('Changed (B)').fill('typed\nTEXT\n');
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByTestId('summary')).toContainText('~1 modified');

  // swapping moves whole sides
  await chooseFile(page, 'A', { name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('one\ntwo\n') });
  await page.getByRole('button', { name: 'Swap A and B' }).click();
  await expect(page.getByLabel('Original (A)')).toHaveValue('typed\nTEXT\n');
  const slotB = page.getByTestId('slot-B');
  await expect(slotB).toContainText('a.txt');
  // B's text is still there behind the file
  await slotB.getByRole('button', { name: 'Remove file' }).click();
  await expect(page.getByLabel('Changed (B)')).toHaveValue('typed\ntext\n');
});

test('takes a file dropped onto the text box', async ({ page }) => {
  await page.goto('./');
  const dataTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['dropped\n'], 'dropped.txt', { type: 'text/plain' }));
    return transfer;
  });
  await page.getByLabel('Original (A)').dispatchEvent('drop', { dataTransfer });
  await expect(page.getByTestId('slot-A')).toContainText('dropped.txt');
});

test('compares files above the index limit from an index of their lines', async ({ page }, testInfo) => {
  // 55 MiB (~58 MB) per file: index mode (LIMITS.text.indexBytes is 50 MB); B has one changed line far down
  const line = (i: number) => `${String(i).padStart(9, '0')} ${'lorem ipsum '.repeat(7)}\n`;
  const count = Math.ceil((55 * 1024 * 1024) / line(0).length);
  const rows = Array.from({ length: count }, (_, i) => line(i));
  const pathA = testInfo.outputPath('large-a.txt');
  const pathB = testInfo.outputPath('large-b.txt');
  await writeFile(pathA, rows.join(''));
  rows[400_000] = 'the only changed line\n';
  await writeFile(pathB, rows.join(''));

  await page.goto('./');
  await page.getByLabel('File for side A', { exact: true }).setInputFiles(pathA);
  await page.getByLabel('File for side B', { exact: true }).setInputFiles(pathB);
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByText(/compared from an index of their lines/)).toBeVisible();
  await page.getByRole('button', { name: 'Compare anyway' }).click();

  const summary = page.getByTestId('summary');
  await expect(summary).toContainText('Large files: compared from an index of their lines', { timeout: 30_000 });
  await expect(summary).toContainText('~1 modified');
  const diff = page.getByTestId('diff-scroll');
  await expect(diff).toContainText('the only changed line');
  await expect(diff).toContainText('000399999');

  const search = page.getByLabel('Search in both files');
  await search.fill('only changed');
  await expect(page.getByTestId('search-status')).toHaveText('1 match', { timeout: 30_000 });
});
