import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { chooseFile } from './helpers.ts';

/** The structural comparison of JSON / JSON5: summary, tree, change list, options, fallback to text. */

const ORDER = {
  id: 'order-1',
  customer: { name: 'Anna', city: 'Berlin' },
  items: [
    { sku: 'A-1', qty: 1, price: 9.5 },
    { sku: 'B-2', qty: 2, price: 4 },
    { sku: 'C-3', qty: 1, price: 12 },
  ],
  meta: { updated: '2026-01-01T10:00:00Z' },
};

async function compareTexts(page: Page, a: string, b: string) {
  await page.goto('./');
  await page.getByLabel('Original (A)').fill(a);
  await page.getByLabel('Changed (B)').fill(b);
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByTestId('summary')).toBeVisible();
}

test('JSON and JSON5 with the same data have no differences', async ({ page }) => {
  await page.goto('./');
  await chooseFile(page, 'A', {
    name: 'order.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(ORDER, null, 2)),
  });
  const json5 = `// the same order
{ meta: { updated: '2026-01-01T10:00:00Z' }, id: 'order-1',
  customer: { city: 'Berlin', name: 'Anna', },
  items: [{ sku: 'A-1', qty: 1, price: 9.50 }, { sku: 'B-2', qty: 2, price: 4.0 }, { sku: 'C-3', qty: 1, price: 1.2e1 }],
}`;
  await chooseFile(page, 'B', { name: 'order.json5', mimeType: 'text/plain', buffer: Buffer.from(json5) });
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  const summary = page.getByTestId('summary');
  await expect(summary).toContainText('No differences in the data.');
  await expect(summary).toContainText('order.json · JSON');
  await expect(summary).toContainText('order.json5 · JSON5');
  // the same data, but not the same bytes
  await expect(page.getByTestId('bytes-check')).toHaveText('Bytes do not match');
});

test('shows the changes in the tree and the list, linked', async ({ page }) => {
  const changed = structuredClone(ORDER);
  changed.customer.city = 'Hamburg';
  changed.items = [changed.items[1], changed.items[0]].map((item) => ({ ...item })) as typeof ORDER.items;
  (changed.items[0] as { price: number }).price = 4.2;
  (changed as { note?: string }).note = 'gift';
  await compareTexts(page, JSON.stringify(ORDER), JSON.stringify(changed));

  const summary = page.getByTestId('summary');
  const tree = page.getByTestId('tree-view');
  const list = page.getByTestId('tree-changes');
  // by position: items 0 and 1 changed, item 2 removed
  await expect(summary).toContainText('added');
  await expect(tree).toContainText('city');
  await expect(tree.locator('.tree-row.changed').first()).toContainText('"Berlin"→"Hamburg"');
  await expect(tree).toContainText('note');
  await expect(list).toContainText('$.customer.city');

  // matched by sku: the move, the price change and the removal of C-3
  await page.getByLabel(/^Arrays/).fill('/items by sku');
  await page.getByLabel(/^Arrays/).press('Enter');
  await expect(summary).toContainText('↕1 moved');
  await expect(list).toContainText('$.items[0].price');
  const price = list.locator('button.tree-change', { hasText: '$.items[0].price' });
  await expect(price.locator('.value')).toHaveText(['4', '4.2']);
  await expect(list.getByRole('button', { name: /^↕ Moved/ })).toContainText('1');

  // next change: highlighted in the tree and the list
  await page.getByRole('button', { name: 'Next change' }).click();
  await expect(page.getByTestId('change-position')).toHaveText(/^Change 1 of \d+$/);
  await expect(tree.locator('.tree-row.current')).toHaveCount(1);
  await expect(list.locator('.tree-change.current .number')).toHaveText('1');

  // clicking a change in the list selects it
  await list.locator('button.tree-change', { hasText: '$.note' }).click();
  await expect(tree.locator('.tree-row.current')).toContainText('note');

  // filtering the list
  await list.getByRole('button', { name: /^− Removed/ }).click();
  await expect(list.locator('button.tree-change')).toHaveCount(1);
  await expect(list.locator('button.tree-change')).toContainText('$.items[2]');
});

test('ignores paths and reports invalid options', async ({ page }) => {
  const changed = structuredClone(ORDER);
  changed.meta.updated = '2026-02-01T08:00:00Z';
  await compareTexts(page, JSON.stringify(ORDER), JSON.stringify(changed));
  await expect(page.getByTestId('tree-changes')).toContainText('$.meta.updated');

  const ignore = page
    .getByTestId('structure-options')
    .getByLabel(/^Ignore/)
    .and(page.getByRole('textbox'));
  await ignore.fill('meta/updated');
  await ignore.press('Enter');
  await expect(page.getByRole('alert')).toContainText('"meta/updated" is no JSON Pointer');

  await ignore.fill('/meta/updated');
  await ignore.press('Enter');
  await expect(page.getByTestId('summary')).toContainText('No differences in the data (with the current options).');
});

test('compares as text when a side is not valid JSON, or when chosen', async ({ page }) => {
  await compareTexts(page, '{"a": 1, "b": [1, 2]}', '{"a": 1, "b": [1, 2,, ]}');
  await expect(page.getByTestId('structure-error')).toContainText('Compared as text: B is not valid JSON (line 1');
  await expect(page.getByTestId('diff-scroll')).toBeVisible();

  await compareTexts(page, '{"b": 1, "a": 2}', '{"a": 2, "b": 1}');
  await expect(page.getByTestId('summary')).toContainText('No differences in the data.');
  await page.getByRole('combobox', { name: /^Compare/ }).selectOption('text');
  await expect(page.getByTestId('summary')).toContainText('modified');
});

test('exports the changes as JSON Patch, JSON and CSV', async ({ page }) => {
  await compareTexts(page, '{"a": 1, "b": [1, 2], "c": true}', '{"a": 2, "b": [1, 2, 3]}');
  const exports = page.getByTestId('tree-export');

  const save = async (name: string) => {
    const download = page.waitForEvent('download');
    await exports.getByRole('button', { name, exact: true }).click();
    const file = await download;
    return { name: file.suggestedFilename(), text: await readFile(await file.path(), 'utf-8') };
  };

  const patch = await save('JSON Patch');
  expect(patch.name).toBe('patch.json');
  expect(JSON.parse(patch.text)).toEqual([
    { op: 'replace', path: '/a', value: 2 },
    { op: 'remove', path: '/c' },
    { op: 'add', path: '/b/2', value: 3 },
  ]);
  const json = await save('JSON');
  expect(json.name).toBe('changes.json');
  expect(JSON.parse(json.text)).toMatchObject({ stats: { added: 1, removed: 1, changed: 1, moved: 0 } });
  const csv = await save('CSV');
  expect(csv.name).toBe('changes.csv');
  expect(csv.text).toContain('1,changed,$.a,/a,1,2,');
});

test('groups the changes into patterns, linked to the list and the tree', async ({ page }) => {
  const items = Array.from({ length: 50 }, (_, i) => ({ id: i, price: 10 + i, currency: 'EUR' }));
  const raised = items.map((item) => ({ ...item, price: Math.round(item.price * 105) / 100, currency: 'USD' }));
  await compareTexts(page, JSON.stringify({ items }), JSON.stringify({ items: raised }));

  const patterns = page.getByTestId('tree-patterns');
  const prices = patterns.getByRole('button', { name: /\$\.items\[\*\]\.price/ });
  await expect(prices).toContainText('all +5.0 %');
  await expect(patterns.getByRole('button', { name: /\$\.items\[\*\]\.currency/ })).toContainText('all "EUR" → "USD"');

  await prices.click();
  await expect(prices).toHaveAttribute('aria-pressed', 'true');
  const list = page.getByTestId('tree-changes');
  // the list is windowed: the chip has the count
  await expect(list.getByRole('button', { name: /clear/ })).toContainText('$.items[*].price 50');
  await expect(list.locator('button.tree-change').first()).toContainText('$.items[0].price');
  await expect(page.getByTestId('tree-view').locator('.tree-row.current')).toContainText('price');

  // back to all changes
  await list.getByRole('button', { name: /clear/ }).click();
  await expect(list.getByRole('button', { name: /^All/ })).toHaveAttribute('aria-pressed', 'true');
});

test('suggests matching an array by its key when elements were inserted', async ({ page }) => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ sku: `S${i}`, stock: i }));
  const changed = rows.filter((_, i) => i !== 2).map((row) => ({ ...row, stock: row.stock + 1 }));
  await compareTexts(page, JSON.stringify({ rows }), JSON.stringify({ rows: changed }));

  const suggestion = page.getByTestId('key-suggestion');
  await expect(suggestion).toContainText('$.rows: elements are compared by position');
  await suggestion.getByRole('button', { name: 'Match by sku' }).click();

  // compared again: 29 changed stocks and one removed row, nothing more
  const summary = page.getByTestId('summary');
  await expect(summary).toContainText('~29 changed');
  await expect(summary).toContainText('−1 removed');
  await expect(page.getByTestId('key-suggestion')).toHaveCount(0);
  await expect(page.getByLabel(/^Arrays/)).toHaveValue('/rows by sku');
});

test('compares XML by structure: re-ordered and re-indented, one changed attribute', async ({ page }) => {
  const books = [
    '<book id="b1" price="10.00"><title>One</title></book>',
    '<book id="b2" price="12.00"><title>Two</title></book>',
    '<book id="b3" price="15.00"><title>Three</title></book>',
  ];
  const a = `<?xml version="1.0"?>\n<catalog>${books.join('')}</catalog>`;
  const b = `<?xml version="1.0"?>\n<catalog>\n  ${[books[2], books[0]?.replace('10.00', '11.00'), books[1]].join('\n  ')}\n</catalog>\n`;
  await compareTexts(page, a, b);

  // by position, every book differs: the summary suggests matching by @id
  const summary = page.getByTestId('summary');
  await expect(summary).toContainText('pasted text (A) · XML');
  const suggestion = page.getByTestId('key-suggestion');
  await expect(suggestion).toContainText('/catalog/book: elements are compared by position');
  await suggestion.getByRole('button', { name: 'Match by @id' }).click();
  await expect(summary).toContainText('↕');

  // order ignored: exactly the changed attribute
  await page.getByLabel('Ignore order').check();
  await expect(summary).toContainText('~1 changed');
  await expect(summary).toContainText('+0 added');
  await expect(summary).not.toContainText('↕');
  await expect(page.getByTestId('tree-changes')).toContainText('/catalog/book[2]/@price');
  await expect(page.getByTestId('tree-view')).toContainText('"10.00"→"11.00"');
  // no JSON Patch for XML
  await expect(page.getByTestId('tree-export').getByRole('button', { name: 'JSON Patch' })).toHaveCount(0);
});

test('strips XML namespace prefixes if asked', async ({ page }) => {
  await compareTexts(
    page,
    '<a:doc xmlns:a="urn:1"><a:v>1</a:v></a:doc>',
    '<b:doc xmlns:b="urn:1"><b:v>1</b:v></b:doc>',
  );
  await expect(page.getByTestId('summary')).toContainText('1 removed');
  await page.getByRole('combobox', { name: /^XML namespaces/ }).selectOption('strip');
  await expect(page.getByTestId('summary')).toContainText('No differences in the data');
  await expect(page.getByTestId('summary')).toContainText('Namespace prefixes are stripped.');
});

test('exports only the changed elements of A and of B, complete and in the shape of the input', async ({ page }) => {
  const records = (rows: Array<[number, string]>) =>
    JSON.stringify({ meta: { v: 1 }, rows: rows.map(([id, name]) => ({ id, name, tags: ['x'] })) });
  await compareTexts(
    page,
    records([
      [1, 'same'],
      [2, 'old'],
      [3, 'gone'],
    ]),
    records([
      [1, 'same'],
      [2, 'new'],
      [4, 'added'],
    ]),
  );
  await page.getByLabel(/^Arrays/).fill('/rows by id');
  await page.getByLabel(/^Arrays/).press('Enter');
  await expect(page.getByTestId('summary')).toContainText('~1 changed');

  const save = async (side: 'A' | 'B') => {
    const download = page.waitForEvent('download');
    await page
      .getByTestId('tree-export')
      .getByRole('button', { name: `Changed ${side}`, exact: true })
      .click();
    const file = await download;
    return { name: file.suggestedFilename(), data: JSON.parse(await readFile(await file.path(), 'utf-8')) as unknown };
  };
  expect(await save('A')).toEqual({
    name: 'changed-elements-a.json',
    data: {
      rows: [
        { id: 2, name: 'old', tags: ['x'] },
        { id: 3, name: 'gone', tags: ['x'] },
      ],
    },
  });
  expect(await save('B')).toEqual({
    name: 'changed-elements-b.json',
    data: {
      rows: [
        { id: 2, name: 'new', tags: ['x'] },
        { id: 4, name: 'added', tags: ['x'] },
      ],
    },
  });
});
