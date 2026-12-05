import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { writeWorkbook } from '../src/core/formats/xlsx/write.ts';
import { chooseFile, OFFICIAL } from './helpers.ts';

/**
 * Accessibility: axe (WCAG 2.1 A / AA) on every kind of result, in light and dark mode - contrast, names of
 * controls, roles. Keyboard use is tested with the views themselves.
 */

async function compareTexts(page: Page, a: string, b: string) {
  await page.getByLabel('Original (A)').fill(a);
  await page.getByLabel('Changed (B)').fill(b);
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByTestId('summary')).toBeVisible();
}

/** Two workbooks: a changed sheet, a sheet only in A, a sheet only in B. */
async function compareWorkbooks(page: Page) {
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const a = await writeWorkbook([
    {
      name: 'Prices',
      rows: [
        ['sku', 'price'],
        ['S1', 1],
        ['S2', 2],
      ],
    },
    { name: 'Notes', rows: [['text'], ['hello']] },
  ]);
  const b = await writeWorkbook([
    {
      name: 'Prices',
      rows: [
        ['sku', 'price'],
        ['S1', 1.5],
        ['S2', 2],
      ],
    },
    { name: 'Added', rows: [['id'], [1]] },
  ]);
  await chooseFile(page, 'A', { name: 'a.xlsx', mimeType: type, buffer: Buffer.from(await a.arrayBuffer()) });
  await chooseFile(page, 'B', { name: 'b.xlsx', mimeType: type, buffer: Buffer.from(await b.arrayBuffer()) });
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByTestId('table-view')).toBeVisible();
}

async function expectNoViolations(page: Page) {
  // colours are checked as they end up, not halfway through a transition (a button turning enabled)
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running'));
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const found = results.violations.map((violation) => ({
    rule: violation.id,
    impact: violation.impact,
    nodes: violation.nodes.slice(0, 5).map((node) => `${node.target.join(' ')}: ${node.failureSummary ?? ''}`),
  }));
  expect(found).toEqual([]);
}

const RESULTS: Array<{ name: string; a: string; b: string; ready: (page: Page) => Promise<void> }> = [
  {
    name: 'text',
    a: 'one\ntwo\nthree\nfour\n',
    b: 'one\n2\nthree\nfour\nfive\n',
    ready: (page) => expect(page.getByTestId('diff-scroll')).toBeVisible(),
  },
  {
    name: 'tree',
    a: JSON.stringify({
      items: [
        { id: 1, price: 10 },
        { id: 2, price: 20 },
      ],
      currency: 'EUR',
    }),
    b: JSON.stringify({
      items: [
        { id: 1, price: 10.5 },
        { id: 2, price: 21 },
      ],
      currency: 'USD',
    }),
    ready: (page) => expect(page.getByTestId('tree-view')).toBeVisible(),
  },
  {
    name: 'table',
    a: 'sku,name,price\nS1,a,1.00\nS2,b,2.00\nS3,c,3.00\n',
    b: 'sku,name,price\nS1,a,1.05\nS2,b,2.10\nS4,d,4.00\n',
    ready: (page) => expect(page.getByTestId('table-view')).toBeVisible(),
  },
];

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} mode`, () => {
    test.use({ colorScheme: scheme });

    test('the start page, and the Compare button once it can run', async ({ page }) => {
      await page.goto('./');
      await expectNoViolations(page);
      await page.getByLabel('Original (A)').fill('one');
      await page.getByLabel('Changed (B)').fill('two');
      await expect(page.getByRole('button', { name: 'Compare', exact: true })).toBeEnabled();
      await expectNoViolations(page);
    });

    for (const result of RESULTS) {
      test(`a ${result.name} result`, async ({ page }) => {
        await page.goto('./');
        await compareTexts(page, result.a, result.b);
        await result.ready(page);
        await expectNoViolations(page);
      });
    }

    test('an Excel result with sheet tabs', async ({ page }) => {
      await page.goto('./');
      await compareWorkbooks(page);
      await expectNoViolations(page);
    });

    test('every analysis view of a tree and a table result', async ({ page }) => {
      await page.goto('./');
      const tree = RESULTS[1] as (typeof RESULTS)[number];
      await compareTexts(page, tree.a, tree.b);
      const analysis = page.getByTestId('analysis');
      await page.getByTestId('tree-patterns').getByRole('button').first().click();
      await expect(analysis.getByTestId('values-view').getByRole('img').first()).toBeVisible();
      await expectNoViolations(page);
      for (const [tab, ready] of [
        ['Structure', 'icicle'],
        ['Schema', 'schema-diff'],
      ] as const) {
        await analysis.getByRole('tab', { name: tab }).click();
        await expect(analysis.getByTestId(ready)).toBeVisible();
        await expectNoViolations(page);
      }
      await page.goto('./');
      await compareTexts(
        page,
        ['sku,price', 'S1,1', 'S2,2', 'S3,3'].join('\n'),
        ['sku,price', 'S2,2.5', 'S1,1', 'S3,3'].join('\n'),
      );
      await page.getByLabel('Key columns').fill('sku');
      await page.getByLabel('Key columns').press('Enter');
      await expect(page.getByTestId('summary')).toContainText('Rows are matched by sku');
      await expect(analysis.getByTestId('column-stats')).toBeVisible();
      await expectNoViolations(page);
      await analysis.getByRole('tab', { name: 'Moves' }).click();
      await expect(analysis.getByTestId('moves-chart')).toBeVisible();
      await expectNoViolations(page);
    });

    test('the start page and an example result on a phone', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 740 });
      await page.goto('./');
      await expectNoViolations(page);
      await page.getByTestId('welcome').getByRole('button', { name: 'Text', exact: true }).click();
      await expect(page.getByTestId('diff-scroll')).toBeVisible();
      await expectNoViolations(page);
    });

    for (const route of ['licenses', ...(OFFICIAL ? ['imprint', 'privacy'] : [])]) {
      test(`the ${route} page`, async ({ page }) => {
        await page.goto(`./#/${route}`);
        await expect(page.getByRole('heading', { level: 2 }).first()).toBeVisible();
        await expectNoViolations(page);
      });
    }
  });
}

test('tree and table results: n / p step through the changes, the rows can be focused and scrolled', async ({
  page,
}) => {
  await page.goto('./');
  const tree = RESULTS[1];
  const table = RESULTS[2];
  if (!tree || !table) {
    throw new Error('results missing');
  }
  for (const result of [tree, table]) {
    await compareTexts(page, result.a, result.b);
    await result.ready(page);
    const position = page.getByTestId('change-position');
    await page.locator('body').press('n');
    await expect(position).toHaveText(/^Change 1 of \d+$/);
    await page.locator('body').press('n');
    await expect(position).toHaveText(/^Change 2 of \d+$/);
    await page.locator('body').press('p');
    await expect(position).toHaveText(/^Change 1 of \d+$/);
    // typing into a field doesn't navigate
    await page.getByLabel('Original (A)').press('n');
    await expect(position).toHaveText(/^Change 1 of \d+$/);
    await page.getByLabel('Original (A)').fill(result.a);
    const scroller = page.getByTestId(result.name === 'tree' ? 'tree-scroll' : 'table-scroll');
    await scroller.focus();
    await expect(scroller).toBeFocused();
  }
});

test('sheet tabs: one tab stop, arrow keys switch the sheet and keep the focus', async ({ page }) => {
  await page.goto('./');
  await compareWorkbooks(page);
  const tabs = page.getByTestId('sheet-tabs').getByRole('tab');
  await expect(tabs).toHaveCount(3);
  await expect(tabs.nth(0)).toHaveAttribute('tabindex', '0');
  await expect(tabs.nth(1)).toHaveAttribute('tabindex', '-1');
  await tabs.nth(0).focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.nth(1)).toBeFocused();
  await expect(page.getByTestId('summary')).toContainText('−1 row removed');
  await page.keyboard.press('End');
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.nth(0)).toBeFocused();
  await expect(page.locator('#sheet-panel')).toContainText('~1 cell changed');
});
