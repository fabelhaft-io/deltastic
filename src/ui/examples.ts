/**
 * Example pairs for the empty page ("Try an example"): small, synthetic, and each showing what its kind of
 * comparison does - a changed configuration (text), a price list with a pattern (JSON), a re-sorted table (CSV).
 */

export interface Example {
  id: 'text' | 'json' | 'csv';
  label: string;
  a: string;
  b: string;
}

const config = (lines: string[]) => `${lines.join('\n')}\n`;

const TEXT: Example = {
  id: 'text',
  label: 'Text',
  a: config([
    '# server settings',
    'host = example.org',
    'port = 8080',
    'timeout = 30',
    'retries = 3',
    '',
    '# logging',
    'log_level = info',
    'log_file = /var/log/app.log',
  ]),
  b: config([
    '# server settings',
    'host = example.org',
    'port = 8443',
    'timeout = 60',
    'compression = gzip',
    '',
    '# logging',
    'log_level = debug',
    'log_file = /var/log/app.log',
  ]),
};

const PRODUCTS = [
  { sku: 'P-100', name: 'Puzzle with 500 pieces', category: 'toys', price: 12 },
  { sku: 'P-101', name: 'Card game', category: 'toys', price: 8 },
  { sku: 'P-102', name: 'Atlas of the stars', category: 'books', price: 24 },
  { sku: 'P-103', name: 'Building blocks', category: 'toys', price: 30 },
  { sku: 'P-104', name: 'Field guide: birds', category: 'books', price: 18 },
  { sku: 'P-105', name: 'Marble run', category: 'toys', price: 45 },
];

const round = (value: number) => Math.round(value * 100) / 100;

const JSON_EXAMPLE: Example = {
  id: 'json',
  label: 'JSON',
  a: `${JSON.stringify({ currency: 'EUR', products: PRODUCTS }, null, 2)}\n`,
  // every price +5 %, every toy now a game, one product gone, one new
  b: `${JSON.stringify(
    {
      currency: 'EUR',
      products: [
        ...PRODUCTS.filter((product) => product.sku !== 'P-104').map((product) => ({
          ...product,
          category: product.category === 'toys' ? 'games' : product.category,
          price: round(product.price * 1.05),
        })),
        { sku: 'P-106', name: 'Telescope', category: 'science', price: 89 },
      ],
    },
    null,
    2,
  )}\n`,
};

const csv = (rows: Array<Array<string | number>>) => `${rows.map((row) => row.join(',')).join('\n')}\n`;
const HEADER = ['sku', 'name', 'category', 'price'];

const CSV_EXAMPLE: Example = {
  id: 'csv',
  label: 'CSV',
  a: csv([HEADER, ...PRODUCTS.map((product) => [product.sku, product.name, product.category, product.price])]),
  // sorted by name, one price changed, one row added: by position nearly every row differs - match by sku
  b: csv([
    HEADER,
    ...[...PRODUCTS, { sku: 'P-106', name: 'Telescope', category: 'science', price: 89 }]
      .sort((x, y) => x.name.localeCompare(y.name))
      .map((product) => [product.sku, product.name, product.category, product.sku === 'P-102' ? 26 : product.price]),
  ]),
};

export const EXAMPLES: Example[] = [TEXT, JSON_EXAMPLE, CSV_EXAMPLE];
