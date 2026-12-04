import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

/** Reformat end to end: minified vs. pretty JSON / XML, canonical form, syntax errors, download. */

const data = { name: 'Anna', tags: ['a', 'b'], address: { city: 'Berlin', zip: '10115' }, active: true };
const MINIFIED = JSON.stringify({ ...data, padding: 'x'.repeat(100) });
const PRETTY = JSON.stringify({ ...data, padding: 'x'.repeat(100) }, null, 4);

/** Compares two texts; JSON as text (these tests are about Reformat, not the structural comparison). */
async function compareTexts(page: Page, a: string, b: string) {
  await page.goto('./');
  await page.getByRole('combobox', { name: /^Compare/ }).selectOption('text');
  await page.getByLabel('Original (A)').fill(a);
  await page.getByLabel('Changed (B)').fill(b);
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByTestId('summary')).toBeVisible();
}

test('compares minified and pretty JSON value by value', async ({ page }) => {
  await compareTexts(page, MINIFIED, PRETTY.replace('"Berlin"', '"Hamburg"'));
  await expect(page.getByTestId('summary')).toContainText('~1 modified');
  await expect(page.getByTestId('summary')).toContainText('in 1 change');
  const notice = page.getByTestId('reformat-notice');
  await expect(notice).toContainText('Pretty-printed JSON - A looks minified.');
  const diff = page.getByTestId('diff-scroll');
  await expect(diff.locator('mark.word')).toHaveText(['Berlin', 'Hamburg']);

  const download = page.waitForEvent('download');
  await notice.getByRole('button', { name: 'Download formatted A' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('formatted-A.json');
  const text = await readFile(await file.path(), 'utf-8');
  expect(text.startsWith('{\n  "name": "Anna",\n')).toBe(true);
});

test('compares canonically when chosen: key order does not count', async ({ page }) => {
  await compareTexts(page, '{"b": 1.0, "a": [1, 2]}', '{"a": [1, 2], "b": 1}');
  // readable as written: compared as is, with a hint
  await expect(page.getByTestId('summary')).toContainText('modified');
  await expect(page.getByTestId('reformat-notice')).toContainText('readable as written');

  // changing an option re-runs the comparison
  await page.getByRole('combobox', { name: /^Reformat/ }).selectOption('canonical');
  await expect(page.getByTestId('summary')).toContainText('No differences');
  await expect(page.getByTestId('reformat-notice')).toContainText('Canonical JSON');
});

test('formats XML and reports syntax errors with their position', async ({ page }) => {
  const xml = (city: string) => `<person><name>Anna</name><city>${city}</city>${'<pad/>'.repeat(20)}</person>`;
  await compareTexts(page, xml('Berlin'), xml('Hamburg'));
  await expect(page.getByTestId('reformat-notice')).toContainText('Pretty-printed XML');
  await expect(page.getByTestId('summary')).toContainText('~1 modified');
  await expect(page.getByTestId('diff-scroll')).toContainText('<city>Hamburg</city>');

  await page.getByLabel('Changed (B)').fill(xml('Hamburg').replace('</city>', '</town>'));
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByTestId('reformat-notice')).toContainText(
    'B is not valid XML (line 1, column 39: end tag </town> does not match <city> from line 1). Both sides are compared as plain text.',
  );
});

test('normalizes CSV with different delimiters and shows one field per line', async ({ page }) => {
  const rows = (delimiter: string, city: string) =>
    ['id,name,city', '1,Anna,Berlin', `2,"Bob\nJr.",${city}`, '3,Cleo,Bonn']
      .map((row) => row.replaceAll(',', delimiter))
      .join('\n');
  await compareTexts(page, rows(';', 'Köln'), rows(',', 'Kiel'));
  const notice = page.getByTestId('reformat-notice');
  await expect(notice).toContainText('Normalized CSV (one record per line)');
  await expect(notice).toContainText('A is separated by ";", B by ","; both are written with ";".');
  await expect(notice).toContainText('line breaks inside 1 field shown as ⏎');
  await expect(page.getByTestId('summary')).toContainText('~1 modified');
  await expect(page.getByTestId('diff-scroll')).toContainText('2;Bob⏎Jr.;Kiel');

  await page.getByRole('combobox', { name: /^CSV/ }).selectOption('fields');
  await expect(notice).toContainText('Normalized CSV (one field per line)');
  await expect(page.getByTestId('summary')).toContainText('~1 modified');
  await expect(page.getByTestId('changes-list').locator('button.change-row')).toHaveCount(1);
  await expect(page.getByTestId('changes-list')).toContainText('city: Kiel');
});
