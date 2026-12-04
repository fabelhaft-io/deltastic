import { describe, expect, it } from 'vitest';
import { diffTrees } from '../diff/tree/diff.ts';
import { parseJson } from '../formats/json/parse.ts';
import { immediateContext } from '../model/task.ts';
import { DEFAULT_TREE_DIFF_OPTIONS, type TreeDiffOptions } from '../normalize/tree.ts';
import { suggestArrayKeys } from './keys.ts';

async function suggest(a: unknown, b: unknown, options: Partial<TreeDiffOptions> = {}) {
  const rootA = parseJson(JSON.stringify(a));
  const rootB = parseJson(JSON.stringify(b));
  const diff = await diffTrees(rootA, rootB, { ...DEFAULT_TREE_DIFF_OPTIONS, ...options }, immediateContext());
  return suggestArrayKeys(diff, rootA, rootB);
}

const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ name: `row ${i}`, sku: `S${i}`, n: i }));
/** Every row changed and the second one removed: by position, every row after it is paired with its neighbour. */
const shifted = (list: ReturnType<typeof rows>) =>
  list.filter((_, i) => i !== 1).map((row) => ({ ...row, n: row.n + 1000 }));

describe('array key suggestions', () => {
  it('suggests the identifying member when positional pairs disagree on it', async () => {
    const a = rows(20);
    expect(await suggest({ list: a }, { list: shifted(a) })).toEqual([
      { path: '/list', display: '$.list', key: 'sku', mismatched: 18, paired: 19 },
    ]);
  });

  it('suggests it when re-ordered elements are removed and added again', async () => {
    const a = rows(5);
    // the last one moved to the front and changed: by position, it is removed and added
    const b = [...a.slice(4).map((row) => ({ ...row, n: -1 })), ...a.slice(0, 4)];
    expect(await suggest({ list: a }, { list: b })).toEqual([
      { path: '/list', display: '$.list', key: 'sku', mismatched: 1, paired: 0 },
    ]);
    // a removed and an added element with different keys: nothing to fix
    const replaced = [...a.slice(0, 4), { name: 'new', sku: 'S99', n: 99 }];
    expect(await suggest({ list: a }, { list: replaced })).toEqual([]);
  });

  it('prefers the usual names and finds nested arrays', async () => {
    const a = { orders: [1, 2].map((o) => ({ lines: rows(5).map((row) => ({ ...row, id: row.n * 7 })), o })) };
    const b = { orders: a.orders.map((order) => ({ ...order, lines: shifted(order.lines) })) };
    const [suggestion] = await suggest(a, b);
    expect(suggestion).toMatchObject({ path: '/orders/*/lines', display: '$.orders[*].lines', key: 'id' });
  });

  it('suggests nothing if the pairs agree, there is a rule, or no member is unique', async () => {
    const a = rows(10);
    expect(
      await suggest(
        a,
        a.map((row) => ({ ...row, n: -1 })),
      ),
    ).toEqual([]);
    expect(await suggest(a, shifted(a), { arrays: [{ path: '', mode: 'position' }] })).toEqual([]);
    const same = a.map((row) => ({ kind: 'x', n: row.n }));
    expect(
      await suggest(
        same,
        same.slice(1).map((row) => ({ ...row, n: row.n + 1 })),
      ),
    ).toEqual([]);
  });
});
