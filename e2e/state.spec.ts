import { writeFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

/** The comparison state: the main button, re-runs on option changes, the large-file warning, drops beside the slots. */

const mainButton = (page: Page) => page.locator('.actions button');

async function openCsvExample(page: Page) {
  await page.goto('./');
  await page.getByTestId('welcome').getByRole('button', { name: 'CSV', exact: true }).click();
  await expect(page.getByTestId('table-view')).toBeVisible();
  await expect(mainButton(page)).toHaveText('Clear');
}

test('typing an option and clicking Clear clears both sides; the option stays', async ({ page }) => {
  await openCsvExample(page);
  // not applied yet: leaving the field (by pressing the button) applies it and re-runs the comparison
  await page.getByLabel('Key columns').fill('sku');
  await mainButton(page).click();

  await expect(page.getByTestId('welcome')).toBeVisible();
  await expect(page.getByLabel('Original (A)')).toHaveValue('');
  await expect(page.getByLabel('Changed (B)')).toHaveValue('');
  await expect(page.getByTestId('status')).not.toContainText('Cancelled');
  await expect(page.getByLabel('Key columns')).toHaveValue('sku');
  await expect(mainButton(page)).toHaveText('Compare');
});

test('a result computed with other options offers Compare, which uses an option still being typed', async ({
  page,
}) => {
  await openCsvExample(page);
  const sideB = page.getByLabel('Changed (B)');
  const original = await sideB.inputValue();
  const summary = page.getByTestId('summary');

  // an option changed while B was edited: nothing re-runs
  await sideB.fill(`${original}P-999,Lamp,home,5\n`);
  await expect(mainButton(page)).toHaveText('Compare');
  await page.getByLabel('Key columns').fill('sku');
  await page.getByLabel('Key columns').press('Enter');
  await expect(summary).not.toContainText('Rows are matched by sku');

  // B as it was: the inputs of the result, but not its options
  await sideB.fill(original);
  await expect(mainButton(page)).toHaveText('Compare');

  // typed without Enter, then Compare: compared with both options
  await page.getByLabel('Ignore columns').fill('category');
  await mainButton(page).click();
  await expect(summary).toContainText('Rows are matched by sku');
  await expect(page.getByTestId('status')).not.toContainText('Cancelled');
  await expect(page.getByLabel('Ignore columns')).toHaveValue('category');
  await expect(mainButton(page)).toHaveText('Clear');
});

test('"Match rows by" compares at once, also after a side was edited', async ({ page }) => {
  await openCsvExample(page);
  const sideB = page.getByLabel('Changed (B)');
  await sideB.fill(`${await sideB.inputValue()}P-999,Lamp,home,5\n`);
  await expect(mainButton(page)).toHaveText('Compare');

  await page.getByTestId('key-suggestion').getByRole('button', { name: 'Match rows by sku' }).click();
  const summary = page.getByTestId('summary');
  await expect(summary).toContainText('Rows are matched by sku');
  // the example's added row and the one added here
  await expect(summary).toContainText('+2 rows added');
  await expect(mainButton(page)).toHaveText('Clear');
});

test('after Cancel, changing an option does not start the comparison again', async ({ page }, testInfo) => {
  // ~20 MB per file (below the large-file warning), every line different: seconds of work, time to cancel
  const lines = (prefix: string) =>
    Array.from({ length: 400_000 }, (_, i) => `${prefix} ${i} ${(i * 7919) % 100_003} lorem ipsum dolor\n`).join('');
  const pathA = testInfo.outputPath('slow-a.txt');
  const pathB = testInfo.outputPath('slow-b.txt');
  await writeFile(pathA, lines('alpha'));
  await writeFile(pathB, lines('omega'));

  await page.goto('./');
  await page.getByLabel('File for side A', { exact: true }).setInputFiles(pathA);
  await page.getByLabel('File for side B', { exact: true }).setInputFiles(pathB);
  const main = mainButton(page);
  await main.click();
  await expect(main).toHaveText('Cancel');
  await main.click();
  const status = page.getByTestId('status');
  await expect(status).toHaveText('Cancelled.');

  await page.getByLabel('Ignore case').first().check();
  await expect(main).toHaveText('Compare');
  await expect(status).toHaveText('Cancelled.');
});

test('the large-file warning is honest about tables, and goes when a file is replaced or the sides swapped', async ({
  page,
}, testInfo) => {
  // ~60 MB of CSV: above the index limit, but compared as a table - in memory
  const rows = Array.from({ length: 2_400_000 }, (_, i) => `S${i},item ${i},${i % 100}.50\n`);
  const large = testInfo.outputPath('large.csv');
  await writeFile(large, `sku,name,price\n${rows.join('')}`);
  const small = { name: 'small.csv', mimeType: 'text/csv', buffer: Buffer.from('sku,name,price\nS1,item 1,1.50\n') };
  const fileA = page.getByLabel('File for side A', { exact: true });
  const fileB = page.getByLabel('File for side B', { exact: true });

  await page.goto('./');
  await fileA.setInputFiles(large);
  await fileB.setInputFiles(small);
  const warning = page.getByRole('alert').filter({ hasText: 'These files are large' });
  await mainButton(page).click();
  await expect(warning).toContainText('needs a lot of memory');
  await expect(warning).not.toContainText('never have to fit into memory');

  // another file: the warning was about the one before
  await fileA.setInputFiles({ ...small, name: 'other.csv' });
  await expect(warning).toBeHidden();

  await fileA.setInputFiles(large);
  await mainButton(page).click();
  await expect(warning).toBeVisible();
  await page.getByRole('button', { name: 'Swap A and B' }).click();
  await expect(warning).toBeHidden();
});

test('the Format select stays usable with Reformat off: it also tells the structure what the files are', async ({
  page,
}) => {
  await page.goto('./');
  await page.getByTestId('welcome').getByRole('button', { name: 'JSON', exact: true }).click();
  await expect(page.getByTestId('tree-view')).toBeVisible();
  const format = page.getByRole('combobox', { name: /^Format/ });

  await page.getByRole('combobox', { name: /^Reformat/ }).selectOption('off');
  await expect(format).toBeEnabled();
  await format.selectOption('csv');
  await expect(page.getByTestId('table-view')).toBeVisible();
  // and back, without switching Reformat on again
  await format.selectOption('auto');
  await expect(page.getByTestId('tree-view')).toBeVisible();

  // used by neither: disabled
  await page.getByRole('combobox', { name: /^Compare/ }).selectOption('text');
  await expect(format).toBeDisabled();
  await page.getByRole('combobox', { name: /^Reformat/ }).selectOption('auto');
  await expect(format).toBeEnabled();
});

test('a file dropped beside the slots is ignored instead of opened; the slots still take drops', async ({ page }) => {
  await page.goto('./');
  const dispatch = (selector: string) =>
    page.evaluate((target) => {
      const element = document.querySelector(target);
      if (!element) {
        throw new Error(`no ${target}`);
      }
      const transfer = new DataTransfer();
      transfer.items.add(new File(['dropped\n'], 'dropped.txt', { type: 'text/plain' }));
      const prevented = (type: string) => {
        const event = new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true });
        element.dispatchEvent(event);
        return event.defaultPrevented;
      };
      return { dragover: prevented('dragover'), drop: prevented('drop') };
    }, selector);

  // the browser would open the file (and leave the page) if the drop were not cancelled
  expect(await dispatch('[data-testid="welcome"]')).toEqual({ dragover: true, drop: true });
  expect(await dispatch('.options-bar')).toEqual({ dragover: true, drop: true });
  await expect(page.getByTestId('slot-A')).not.toContainText('dropped.txt');

  expect(await dispatch('[data-testid="slot-A"] textarea')).toEqual({ dragover: true, drop: true });
  await expect(page.getByTestId('slot-A')).toContainText('dropped.txt');
});

test('"Compare by structure / as text" is kept: after a reload and when starting over', async ({ page }) => {
  await page.goto('./');
  await page.getByTestId('welcome').getByRole('button', { name: 'JSON', exact: true }).click();
  const compare = page.getByRole('combobox', { name: /^Compare/ });
  await expect(compare).toHaveValue('structure');
  await compare.selectOption('text');
  await expect(page.getByTestId('summary')).toContainText('modified');

  await page.reload();
  await page.getByTestId('welcome').getByRole('button', { name: 'JSON', exact: true }).click();
  await expect(compare).toHaveValue('text');
  await expect(page.getByTestId('summary')).toContainText('modified');

  await page.getByRole('link', { name: 'deltastic', exact: true }).click();
  await page.getByTestId('welcome').getByRole('button', { name: 'JSON', exact: true }).click();
  await expect(compare).toHaveValue('text');
  expect(await page.evaluate(() => window.localStorage.getItem('deltastic-compare'))).toBe('text');
});
