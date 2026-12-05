import { describe, expect, it } from 'vitest';
import { DEFAULT_TABLE_DIFF_OPTIONS, diffTables } from '../diff/table/diff.ts';
import { TableView } from '../diff/table/view.ts';
import { diffTrees } from '../diff/tree/diff.ts';
import { parseCsvTable } from '../formats/csv/table.ts';
import { parseJson } from '../formats/json/parse.ts';
import { immediateContext } from '../model/task.ts';
import { JsonScalar } from '../model/tree.ts';
import { DEFAULT_TREE_DIFF_OPTIONS, type TreeDiffOptions } from '../normalize/tree.ts';
import { tableMoves, treeMoves } from './moves.ts';
import { analyzePatterns } from './patterns.ts';
import { buildSchema, isUnder, MAP_KEYS } from './schema.ts';
import { columnStats } from './table.ts';
import { histogram, summarizeValues } from './values.ts';

async function compare(a: unknown, b: unknown, options: Partial<TreeDiffOptions> = {}) {
  const rootA = parseJson(JSON.stringify(a));
  const rootB = parseJson(JSON.stringify(b));
  const diff = await diffTrees(rootA, rootB, { ...DEFAULT_TREE_DIFF_OPTIONS, ...options }, immediateContext());
  return { rootA, rootB, diff };
}

const number = (n: number) => new JsonScalar('number', String(n));
const string = (text: string) => new JsonScalar('string', JSON.stringify(text));

describe('value views', () => {
  it('bins numbers into equal bins, the maximum into the last one', () => {
    expect(histogram([0, 1, 2, 3, 4], 2)).toEqual({ min: 0, max: 4, counts: [2, 3] });
    expect(histogram([5, 5, 5])).toEqual({ min: 5, max: 5, counts: [3] });
    expect(histogram([])).toEqual({ min: 0, max: 0, counts: [] });
  });

  it('shows changed numbers as differences, percentages and old / new points', () => {
    const pairs = [10, 20, 40].map((x) => ({ a: number(x), b: number(x * 1.5) }));
    const summary = summarizeValues('changed', pairs);
    expect(summary).toMatchObject({ type: 'numbers', count: 3, numeric: 3, points: [10, 15, 20, 30, 40, 60] });
    if (summary.type !== 'numbers') {
      throw new Error(summary.type);
    }
    expect(summary.difference).toMatchObject({ min: 5, max: 20 });
    expect(summary.percent).toEqual({ min: 50, max: 50, counts: [3] });
    // numbers written as strings count too (CSV, XML)
    expect(
      summarizeValues('changed', [
        { a: string('1.5'), b: string('2') },
        { a: string('3'), b: string('4') },
      ]),
    ).toMatchObject({ type: 'numbers', numeric: 2 });
  });

  it('shows other changes as flows from old to new values, and added values by frequency', () => {
    const pairs = [
      ...Array.from({ length: 5 }, () => ({ a: string('toys'), b: string('games') })),
      { a: string('books'), b: string('media') },
      { a: string('toys'), b: null },
    ];
    expect(summarizeValues('changed', pairs)).toEqual({
      type: 'flows',
      count: 7,
      flows: [
        { a: '"toys"', b: '"games"', count: 5 },
        { a: '"books"', b: '"media"', count: 1 },
        { a: '"toys"', b: '(none)', count: 1 },
      ],
      other: 0,
    });
    const added = [string('x'), string('x'), string('y')].map((b) => ({ a: null, b }));
    expect(summarizeValues('added', added)).toEqual({
      type: 'frequent',
      count: 3,
      values: [
        { value: '"x"', count: 2 },
        { value: '"y"', count: 1 },
      ],
      other: 0,
    });
    expect(
      summarizeValues(
        'added',
        [1, 2, 3].map((n) => ({ a: null, b: number(n) })),
      ),
    ).toMatchObject({
      type: 'distribution',
    });
    expect(summarizeValues('moved', [{ a: number(1), b: number(1) }])).toEqual({ type: 'none', count: 1 });
  });
});

describe('schema', () => {
  it('lists every path with counts, types, array lengths and the changes below it', async () => {
    const a = {
      items: [
        { id: 1, price: 10 },
        { id: 2, price: 20 },
      ],
      note: 'x',
    };
    const b = {
      items: [
        { id: 1, price: 10.5 },
        { id: 2, price: '21' },
        { id: 3, price: 30, tag: null },
      ],
    };
    const { rootA, rootB, diff } = await compare(a, b);
    const { nodes, truncated } = await buildSchema(rootA, rootB, diff.changes, 'json', immediateContext());
    expect(truncated).toBe(false);
    const byPath = new Map(nodes.map((node) => [node.display, node]));
    expect([...byPath.keys()]).toEqual([
      '$',
      '$.items',
      '$.items[*]',
      '$.items[*].id',
      '$.items[*].price',
      '$.items[*].tag',
      '$.note',
    ]);
    expect(byPath.get('$.items')).toMatchObject({
      a: { count: 1, types: { array: 1 }, lengths: { min: 2, max: 2, total: 2 } },
      b: { count: 1, lengths: { min: 3, max: 3, total: 3 } },
    });
    expect(byPath.get('$.items[*].price')).toMatchObject({
      a: { count: 2, types: { number: 2 } },
      b: { count: 3, types: { number: 2, string: 1 } },
      changes: 2,
      size: 3,
      label: 'price',
    });
    expect(byPath.get('$.note')).toMatchObject({ a: { count: 1 }, b: { count: 0 }, changes: 1 });
    // changes and sizes add up towards the root
    expect(byPath.get('$')?.changes).toBe(diff.changes.length);
    expect(byPath.get('$.items[*]')?.size).toBe(3 + 3 + 1);
    // parents come before their children
    nodes.forEach((node, i) => expect(node.parent).toBeLessThan(i));
  });

  it('collapses objects used as maps into one path', async () => {
    const byId = (n: number, value: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`id${i}`, { value: i === 0 ? value : i }]));
    const { rootA, rootB, diff } = await compare({ byId: byId(MAP_KEYS + 20, 1) }, { byId: byId(MAP_KEYS + 20, 2) });
    const { nodes } = await buildSchema(rootA, rootB, diff.changes, 'json', immediateContext());
    expect(nodes.map((node) => node.display)).toEqual(['$', '$.byId', '$.byId[*]', '$.byId[*].value']);
    expect(nodes[1]?.map).toBe(true);
    expect(nodes[3]).toMatchObject({ a: { count: MAP_KEYS + 20 }, changes: 1 });
    expect(isUnder('/byId/id0/value', '/byId/*')).toBe(true);
    expect(isUnder('/byId', '/byId/*')).toBe(false);
    expect(isUnder('/other/x', '/byId')).toBe(false);
  });
});

describe('moves', () => {
  it('shows the moved elements of the array with the most moves', async () => {
    const items = Array.from({ length: 6 }, (_, i) => ({ id: i }));
    const b = [items[0], items[4], items[1], items[2], items[3], items[5]];
    const { rootA, rootB, diff } = await compare(
      { items },
      { items: b },
      { arrays: [{ path: '/items', mode: 'key', key: 'id' }] },
    );
    const analysis = analyzePatterns(diff, rootA, rootB);
    expect(analysis.groups.map((group) => group.kind)).toEqual(['moved']);
    const moves = treeMoves(diff.changes, rootA, rootB, 'json');
    expect(moves).toEqual({
      label: '$.items',
      lengthA: 6,
      lengthB: 6,
      moved: 1,
      matched: null,
      arrays: 1,
      pairs: [4, 1],
      sampled: false,
    });
  });

  it('finds the rows of a table matched by key that are in another order', async () => {
    const rows = ['id,v', '1,a', '2,b', '3,c', '4,d'];
    const a = parseCsvTable(rows.join('\n'));
    const b = parseCsvTable(['id,v', '1,a', '3,c', '4,d', '2,b'].join('\n'));
    const options = { ...DEFAULT_TABLE_DIFF_OPTIONS, keyColumns: ['id'] };
    const diff = await diffTables(a, b, options, immediateContext());
    expect(tableMoves(diff, 4, 4)).toMatchObject({ label: 'rows', moved: 1, matched: 4, pairs: [1, 3] });
    const byPosition = await diffTables(a, b, DEFAULT_TABLE_DIFF_OPTIONS, immediateContext());
    expect(tableMoves(byPosition, 4, 4)).toBeNull();
    expect(tableMoves(await diffTables(a, a, options, immediateContext()), 4, 4)).toBeNull();
  });
});

describe('column statistics', () => {
  it('counts filled and distinct values and finds types and ranges per side', async () => {
    const a = parseCsvTable(['id,price,day,flag,name', '1,9.5,2024-01-02,yes,a', '2,,2024-03-04,no,b'].join('\n'));
    const b = parseCsvTable(['id,price,day,name', '1,10,2024-01-02,a', '2,12.5,2024-01-01,b'].join('\n'));
    const diff = await diffTables(a, b, { ...DEFAULT_TABLE_DIFF_OPTIONS, keyColumns: ['id'] }, immediateContext());
    const stats = columnStats(new TableView(diff, a, b));
    const byName = new Map(stats.map((column) => [column.name, column]));
    expect(byName.get('price')).toMatchObject({
      changed: 2,
      a: { present: true, filled: 1, rows: 2, distinct: 1, type: 'number', min: '9.5', max: '9.5' },
      b: { filled: 2, type: 'number', min: '10', max: '12.5' },
    });
    expect(byName.get('day')).toMatchObject({ a: { type: 'date', min: '2024-01-02', max: '2024-03-04' } });
    expect(byName.get('flag')).toMatchObject({ state: 'removed', a: { type: 'boolean' }, b: { present: false } });
    expect(byName.get('name')).toMatchObject({ a: { type: 'text', min: null }, key: false });
    expect(byName.get('id')?.key).toBe(true);
  });

  it('visits only the rows that reach a column, keeping the first of equal numbers', async () => {
    let reads = 0;
    // rows that count reads of cells past their end
    const counting = (cells: string[]) =>
      new Proxy(cells, {
        get(target, key, receiver) {
          if (typeof key === 'string' && /^\d+$/.test(key) && Number(key) >= target.length) {
            reads++;
          }
          return Reflect.get(target, key, receiver) as unknown;
        },
      });
    const wide = Array.from({ length: 2000 }, (_, i) => (i === 0 ? '1.0' : i === 1999 ? 'far' : ''));
    const rows = [wide, ...Array.from({ length: 100 }, (_, i) => [i % 2 === 0 ? '1' : '2', 'x'])];
    const table = {
      columns: Array.from({ length: 2000 }, (_, i) => `c${i}`),
      header: true,
      rows: rows.map(counting),
      lines: Int32Array.from(rows, (_, i) => i + 2),
      unit: 'row' as const,
    };
    const diff = await diffTables(table, table, DEFAULT_TABLE_DIFF_OPTIONS, immediateContext());
    reads = 0;
    const stats = columnStats(new TableView(diff, table, table));
    expect(reads).toBeLessThan(1000);
    expect(stats[0]?.a).toMatchObject({ filled: 101, type: 'number', min: '1.0', max: '2' });
    expect(stats[1]?.a).toMatchObject({ filled: 100, distinct: 1 });
    expect(stats[1999]?.a).toMatchObject({ filled: 1, type: 'text' });
  });
});
