import { expect, test, type Page } from '@playwright/test';

/** The result views beyond their content: scrolling, focus, error display, the heatmap, the search box. */

async function compareTexts(page: Page, a: string, b: string) {
  await page.goto('./');
  await page.getByLabel('Original (A)').fill(a);
  await page.getByLabel('Changed (B)').fill(b);
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByTestId('summary')).toBeVisible();
}

const lines = (count: number, line: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => line(i)).join('\n') + '\n';

/** A CSV of `count` rows; `changed` rows get another value. */
const csv = (count: number, changed: (i: number) => boolean = () => false) =>
  'id,value\n' + lines(count, (i) => `${i + 1},${changed(i) ? 'new' : 'old'} ${i + 1}`);

test('table: after n the grid scrolls freely, it does not snap back to the change', async ({ page }) => {
  await compareTexts(
    page,
    csv(400),
    csv(400, (i) => i % 50 === 25),
  );
  await page.getByLabel('Changed rows only').uncheck();
  const scroll = page.getByTestId('table-scroll');
  await expect(scroll.locator('.table-row').first()).toContainText('1');
  await scroll.press('n');
  await expect(page.getByTestId('change-position')).toHaveText('Change 1 of 8');
  await expect(scroll.locator('.table-cell.current')).toContainText('new 26');

  for (const top of [3000, 3024, 6000]) {
    await scroll.evaluate((element, to) => (element.scrollTop = to), top);
    await expect(scroll.locator('.table-row', { hasText: `old ${top / 24 + 2}` }).first()).toBeVisible();
    await page.waitForTimeout(300);
    expect(await scroll.evaluate((element) => element.scrollTop)).toBe(top);
  }
  // the next change is scrolled to again
  await scroll.press('n');
  await expect(page.getByTestId('change-position')).toHaveText('Change 2 of 8');
  await expect(scroll.locator('.table-cell.current')).toContainText('new 76');
});

test('focusing buttons in the rows never scrolls a viewport or a row (only the scroll areas)', async ({ page }) => {
  /** Focuses every button in the views, then checks that no viewport or row was scrolled on its own. */
  const focusAll = () =>
    page.evaluate(() => {
      const moved: string[] = [];
      const check = () => {
        for (const element of document.querySelectorAll<HTMLElement>(
          '.diff-viewport, .table-row, .tree-row, .change-row',
        )) {
          if (element.scrollTop !== 0 || element.scrollLeft !== 0) {
            moved.push(`${element.className}: ${element.scrollTop} / ${element.scrollLeft}`);
          }
        }
      };
      const buttons = [...document.querySelectorAll<HTMLElement>('.diff-viewport button')];
      for (const button of buttons) {
        if (button.isConnected) {
          button.focus();
          check();
        }
      }
      return { buttons: buttons.length, moved };
    });

  // a text diff with 100 changes: the change list
  await compareTexts(
    page,
    lines(300, (i) => `line ${i}`),
    lines(300, (i) => (i % 3 === 0 ? `changed ${i}` : `line ${i}`)),
  );
  await expect(page.getByTestId('changes-list').locator('.change-row').nth(5)).toBeVisible();
  let result = await focusAll();
  expect(result.buttons).toBeGreaterThan(10);
  expect(result.moved).toEqual([]);

  // a tree with 200 changes: the tree and its change list
  const object = (value: (i: number) => number) =>
    JSON.stringify(Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`key${i}`, value(i)])));
  await compareTexts(
    page,
    object((i) => i),
    object((i) => i + 1),
  );
  await expect(page.getByTestId('tree-view').locator('.tree-row').nth(5)).toBeVisible();
  result = await focusAll();
  expect(result.buttons).toBeGreaterThan(10);
  expect(result.moved).toEqual([]);

  // a table with 12 columns and every cell changed: the grid (wider than the window) and its change list
  const wide = (prefix: string) =>
    Array.from({ length: 13 }, (_, row) =>
      Array.from({ length: 12 }, (_, column) => (row === 0 ? `c${column}` : `${prefix}${row}.${column}`)).join(','),
    ).join('\n');
  await compareTexts(page, wide('a'), wide('b'));
  await expect(page.getByTestId('table-view').locator('.table-cell.changed').nth(5)).toBeVisible();
  result = await focusAll();
  expect(result.buttons).toBeGreaterThan(10);
  expect(result.moved).toEqual([]);
});

test('opening a fold keeps the keyboard focus in the rows; the change lists are focusable scroll areas', async ({
  page,
}) => {
  await compareTexts(
    page,
    lines(100, (i) => `line ${i}`),
    lines(100, (i) => (i === 50 ? 'changed' : `line ${i}`)),
  );
  const diff = page.getByTestId('diff-scroll');
  await diff
    .getByRole('button', { name: /unchanged lines/ })
    .first()
    .click();
  await expect(diff).toBeFocused();
  const list = page.getByTestId('changes-scroll');
  await expect(list).toHaveAttribute('tabindex', '0');
  await expect(list).toHaveAccessibleName(/n \/ p/);

  await compareTexts(
    page,
    csv(100),
    csv(100, (i) => i === 50),
  );
  const grid = page.getByTestId('table-scroll');
  await grid
    .getByRole('button', { name: /unchanged rows/ })
    .first()
    .click();
  await expect(grid).toBeFocused();
  await expect(page.getByTestId('changes-scroll')).toHaveAccessibleName(/n \/ p/);
});

test('the heatmap names the real rows of the last bucket', async ({ page }) => {
  // 1,000 rows in 77 buckets of 13: the last holds rows 989-1,000
  await compareTexts(
    page,
    csv(1000),
    csv(1000, (i) => i % 100 === 0),
  );
  const heatmap = page.getByTestId('table-heatmap').getByRole('img');
  const box = await heatmap.boundingBox();
  if (!box) {
    throw new Error('no heatmap');
  }
  await heatmap.hover({ position: { x: 3, y: box.height - 2 } });
  await expect(page.getByTestId('table-heatmap')).toContainText('rows 989–1,000: 0 removed, 0 added');
});

test('a failing ruler or line detail shows its error instead of an empty panel', async ({ page }) => {
  // the worker answers requests of an unknown type with an error: rename these two on their way
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: unknown[]) {
      const request = message as { kind?: string; type?: string };
      if (request.kind === 'request' && (request.type === 'ruler' || request.type === 'lineDetail')) {
        message = { ...request, type: `${request.type}Broken` };
      }
      return (post as (message: unknown, ...rest: unknown[]) => void).call(this, message, ...rest);
    };
  });
  await compareTexts(page, 'one\ntwo\n', 'one\n2\n');
  await expect(page.locator('.text-diff > .error')).toHaveText('unknown request type "rulerBroken"');
  await page.getByTestId('diff-scroll').locator('.row.line').first().click();
  await expect(page.getByTestId('line-detail').locator('.error')).toHaveText('unknown request type "lineDetailBroken"');
});

test('one line, one value: the summary counts in the singular', async ({ page }) => {
  await compareTexts(page, 'only', 'other\nline');
  await expect(page.getByTestId('summary')).toContainText('· 1 line ·');
  await expect(page.getByTestId('summary')).toContainText('· 2 lines ·');

  await compareTexts(page, '{}', '{"a": 1}');
  await expect(page.getByTestId('summary')).toContainText('1 value');
  await expect(page.getByTestId('summary')).toContainText('2 values');
});

test('Enter right after typing steps through the hits of the typed query, not the previous one', async ({ page }) => {
  await compareTexts(
    page,
    lines(100, (i) => `line ${i + 1}`),
    lines(100, (i) => (i === 9 ? 'line ten' : `line ${i + 1}`)),
  );
  const search = page.getByLabel('Search in both files');
  const status = page.getByTestId('search-status');
  await search.fill('line 9');
  await expect(status).toHaveText('11 matches');
  // within the debounce: the Enter waits for the new hits
  await search.fill('LINE 3');
  await search.press('Enter');
  await expect(status).toHaveText('1 of 11');
  await expect(page.getByTestId('diff-scroll').locator('.current-hit mark.hit').first()).toHaveText('line 3');
});
