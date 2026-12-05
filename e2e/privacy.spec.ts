import { expect, test, type Page } from '@playwright/test';
import { writeWorkbook } from '../src/core/formats/xlsx/write.ts';
import { chooseFile } from './helpers.ts';

/**
 * Principle 1 (CLAUDE.md): the app makes no network requests - enforced by the Content Security Policy of the
 * production build, verified here in a real browser: on the page and in a blob: worker like the app's own.
 */

declare global {
  interface Window {
    cspViolations: string[];
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.cspViolations.push(`${event.effectiveDirective} ${event.blockedURI}`);
    });
  });
});

async function violations(page: Page): Promise<string[]> {
  return page.evaluate(() => window.cspViolations);
}

test('the build ships a CSP that forbids all network requests', async ({ page }) => {
  await page.goto('./');
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  // the whole policy, directive by directive: a widened directive (unsafe-inline, a host) fails here
  expect(csp?.split('; ')).toEqual([
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    'worker-src blob:',
    "connect-src 'none'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ]);
});

// Same-origin requests: they would succeed without a CSP (no CORS involved), so "blocked" proves the CSP did it.
// The control tests run the same code with the CSP bypassed and expect it to go through.

function fetchFromPage(page: Page): Promise<string> {
  return page.evaluate(() =>
    fetch(location.href).then(
      () => 'sent',
      () => 'blocked',
    ),
  );
}

function fetchFromBlobWorker(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const source = `fetch(${JSON.stringify(location.href)}).then(() => postMessage('sent'), () => postMessage('blocked'));`;
        const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
        worker.onmessage = (event: MessageEvent<string>) => resolve(event.data);
        worker.onerror = () => resolve('worker failed to start');
      }),
  );
}

test('fetch is blocked on the page', async ({ page }) => {
  await page.goto('./');
  expect(await fetchFromPage(page)).toBe('blocked');
  expect(await violations(page)).toContainEqual(expect.stringContaining('connect-src'));
});

test('fetch is blocked in a blob: worker, which inherits the page policy', async ({ page }) => {
  await page.goto('./');
  expect(await fetchFromBlobWorker(page)).toBe('blocked');
});

test.describe('control: with the CSP bypassed', () => {
  test.use({ bypassCSP: true });

  test('the same fetches go through', async ({ page }) => {
    await page.goto('./');
    expect(await fetchFromPage(page)).toBe('sent');
    expect(await fetchFromBlobWorker(page)).toBe('sent');
  });
});

test('comparing files works under the CSP, without any violation', async ({ page }) => {
  await page.goto('./');
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));

  const file = (name: string, content: string | Buffer) => ({
    name,
    mimeType: 'application/octet-stream',
    buffer: Buffer.isBuffer(content) ? content : Buffer.from(content),
  });
  await chooseFile(page, 'A', file('a.txt', 'hello\nworld\n'));
  await chooseFile(page, 'B', file('b.txt', 'hello\nworld\n'));
  await page.getByRole('button', { name: 'Compare' }).click();
  await expect(page.getByTestId('summary')).toContainText('No differences');

  await chooseFile(page, 'B', file('b.txt', 'hello\nthere\n'));
  await page.getByRole('button', { name: 'Compare' }).click();
  await expect(page.getByTestId('summary')).toContainText('~1 modified');
  await expect(page.getByTestId('diff-scroll')).toContainText('there');

  // binary files fall back to the byte comparison
  await chooseFile(page, 'A', file('a.bin', Buffer.from([1, 2, 0, 4])));
  await chooseFile(page, 'B', file('b.bin', Buffer.from([1, 2, 0, 5])));
  await page.getByRole('button', { name: 'Compare' }).click();
  await expect(page.getByTestId('status')).toContainText('first difference at byte 4 (offset 3); A: 4 B, B: 4 B.');

  expect(await violations(page)).toEqual([]);
  expect(requests.filter((url) => !url.startsWith('blob:'))).toEqual([]);
});

test('every kind of result, its analysis views and exports work under the CSP, without any violation', async ({
  page,
}) => {
  await page.goto('./');
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  const welcome = page.getByTestId('welcome');
  const analysis = page.getByTestId('analysis');
  // structure (JSON, XML): patterns with their charts, the structure and schema tabs, an export
  // one page load: the violations are collected per page, and only the app's own files are loaded with it
  for (const name of ['JSON', 'XML']) {
    await welcome.getByRole('button', { name, exact: true }).click();
    await expect(page.getByTestId('tree-view')).toBeVisible();
    await page.getByTestId('tree-patterns').getByRole('button').first().click();
    await expect(analysis.getByTestId('values-view')).toBeVisible();
    for (const [tab, ready] of [
      ['Structure', 'icicle'],
      ['Schema', 'schema-diff'],
    ] as const) {
      await analysis.getByRole('tab', { name: tab }).click();
      await expect(analysis.getByTestId(ready)).toBeVisible();
    }
    const download = page.waitForEvent('download');
    await page.getByTestId('tree-export').getByRole('button', { name: 'JSON', exact: true }).click();
    await download;
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
  }
  // a table (CSV) with its statistics and heatmap, and an Excel workbook
  await welcome.getByRole('button', { name: 'CSV', exact: true }).click();
  await expect(page.getByTestId('table-view')).toBeVisible();
  await expect(analysis.getByTestId('column-stats')).toBeVisible();
  const sheet = (price: number) => [
    {
      name: 'Prices',
      rows: [
        ['sku', 'price'],
        ['S1', price],
      ],
    },
  ];
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  for (const [side, price] of [
    ['A', 1],
    ['B', 2],
  ] as const) {
    const workbook = await writeWorkbook(sheet(price));
    await chooseFile(page, side, {
      name: `${side}.xlsx`,
      mimeType: type,
      buffer: Buffer.from(await workbook.arrayBuffer()),
    });
  }
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByTestId('summary')).toContainText('~1 cell changed');

  expect(await violations(page)).toEqual([]);
  expect(requests.filter((url) => !url.startsWith('blob:') && !url.startsWith('data:'))).toEqual([]);
});

test('the licenses page links the generated license files', async ({ page, request }) => {
  await page.goto('./#/licenses');
  for (const name of ['LICENSE.txt', 'NOTICE.txt', 'THIRD-PARTY-LICENSES.txt']) {
    const href = await page.locator(`a[href$="${name}"]`).first().getAttribute('href');
    expect(href).not.toBeNull();
    const response = await request.get(new URL(href ?? '', page.url()).toString());
    expect(response.ok(), name).toBe(true);
  }
});
