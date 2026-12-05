import { describe, expect, it } from 'vitest';
import { splitLines } from '../../formats/text/lines.ts';
import type { TextFile } from '../../formats/text/read.ts';
import { immediateContext } from '../../model/task.ts';
import { ChangeList, compactParts } from './changes.ts';
import { compareTextFiles, DEFAULT_TEXT_DIFF_OPTIONS } from './compare.ts';
import { TextLayout, type LayoutOptions } from './layout.ts';
import { SPLIT_MAX } from './pairing.ts';
import { TextSearch } from './search.ts';

function textFile(text: string): TextFile {
  const { lines, eols } = splitLines(text);
  return { encoding: 'utf-8', bom: false, lines, eols, sizeBytes: text.length };
}

const compare = (a: string, b: string) =>
  compareTextFiles(textFile(a), textFile(b), DEFAULT_TEXT_DIFF_OPTIONS, immediateContext());

const layoutOf = (comparison: Awaited<ReturnType<typeof compare>>, options: Partial<LayoutOptions> = {}) =>
  new TextLayout(comparison, { mode: 'split', context: 3, expanded: new Set(), ...options });

const numbered = (count: number, change: (i: number) => string = (i) => `line ${i + 1}`) =>
  Array.from({ length: count }, (_, i) => change(i)).join('\n') + '\n';

describe('TextLayout positions', () => {
  // 20 lines, line 10 changed: fold(1-6) 7 8 9 ~10 11 12 13 fold(14-20)
  const a = numbered(20);
  const b = numbered(20, (i) => (i === 9 ? 'line ten' : `line ${i + 1}`));

  it('maps lines to rows, folded lines to their fold', async () => {
    const layout = layoutOf(await compare(a, b));
    expect(layout.rowOf(0, 2, 'a')).toEqual({ row: 0, folded: 0 });
    expect(layout.rowOf(0, 7, 'a')).toEqual({ row: 2, folded: null });
    expect(layout.rowOf(1, 0, 'b')).toEqual({ row: 4, folded: null });
    expect(layout.rowOf(2, 1, 'a')).toEqual({ row: 6, folded: null });
    expect(layout.rowOf(2, 5, 'b')).toEqual({ row: 8, folded: 2 });
  });

  it('maps rows back to positions', async () => {
    const layout = layoutOf(await compare(a, b));
    expect(layout.positionAt(0)).toEqual({ block: 0, offset: 0, side: 'a' });
    expect(layout.positionAt(2)).toEqual({ block: 0, offset: 7, side: 'a' });
    expect(layout.positionAt(6)).toEqual({ block: 2, offset: 1, side: 'a' });
    expect(layout.positionAt(-1).block).toBe(-1);
    expect(layout.positionAt(1000).block).toBe(3);
  });

  it('separates the sides of a replaced block in unified mode', async () => {
    const layout = layoutOf(await compare(a, b), { mode: 'unified' });
    expect(layout.rowOf(1, 0, 'a').row).toBe(4);
    expect(layout.rowOf(1, 0, 'b').row).toBe(5);
    expect(layout.positionAt(5)).toEqual({ block: 1, offset: 0, side: 'b' });
  });

  it('finds the row of a change by number', async () => {
    const layout = layoutOf(await compare(a, b));
    expect(layout.changeRow(1)).toBe(4);
    expect(layout.changeRow(2)).toBeNull();
  });
});

describe('TextSearch', () => {
  const a = 'apple\nbanana\ncherry\ndate\n';
  const b = 'apple\nBANANA split\ncherry\nfig\n';

  it('finds lines in both files, equal lines once', async () => {
    const comparison = await compare(a, b);
    const search = await TextSearch.run(comparison, 'e', true, immediateContext());
    expect(search.total).toBe(3);
    expect(search.hit(0, 'split')).toMatchObject({ side: 'both', a: 0, b: 0 });
    expect(search.hit(1, 'split')).toMatchObject({ side: 'both', a: 2, b: 2 });
    expect(search.hit(2, 'split')).toMatchObject({ side: 'a', a: 3, b: null, total: 3 });
    expect(search.hit(3, 'split')).toBeNull();
  });

  it('ignores case unless asked not to', async () => {
    const comparison = await compare(a, b);
    expect((await TextSearch.run(comparison, 'AN', false, immediateContext())).total).toBe(2);
    expect((await TextSearch.run(comparison, 'an', true, immediateContext())).total).toBe(1);
    expect((await TextSearch.run(comparison, '', false, immediateContext())).total).toBe(0);
  });

  it('orders the hits of a replaced block by view mode', async () => {
    const order = (search: TextSearch, mode: 'split' | 'unified') =>
      [0, 1, 2, 3].map((i) => {
        const hit = search.hit(i, mode);
        return `${hit?.block}${hit?.side}${hit?.offset}`;
      });
    // similar lines, so they are paired - each pair a block of its own, in the same order in both modes
    const small = await compare('start\nx1 abc\nx2 abc\nend\n', 'start\nx y1 abc\nx y2 abc\nend\n');
    const smallSearch = await TextSearch.run(small, 'x', true, immediateContext());
    expect(order(smallSearch, 'split')).toEqual(['1a0', '1b0', '2a0', '2b0']);
    expect(order(smallSearch, 'unified')).toEqual(['1a0', '1b0', '2a0', '2b0']);
    // a block of more pairs than are split stays one block: split pairs its lines, unified shows A, then B
    const lines = (prefix: string) => Array.from({ length: SPLIT_MAX + 1 }, (_, i) => `${prefix}${i} abc`).join('\n');
    const large = await compare(`start\n${lines('x')}\nend\n`, `start\n${lines('x y')}\nend\n`);
    const largeSearch = await TextSearch.run(large, 'x', true, immediateContext());
    expect(order(largeSearch, 'split')).toEqual(['1a0', '1b0', '1a1', '1b1']);
    expect(order(largeSearch, 'unified')).toEqual(['1a0', '1a1', '1a2', '1a3']);
  });

  it('finds the next and previous hit from a position', async () => {
    const comparison = await compare(a, b);
    const search = await TextSearch.run(comparison, 'e', true, immediateContext());
    const layout = layoutOf(comparison);
    // rows: apple, banana|BANANA split, cherry, date|fig
    expect(search.find(layout.positionAt(1), 'next', 'split')).toBe(1);
    expect(search.find(layout.positionAt(1), 'previous', 'split')).toBe(0);
    expect(search.find(layout.positionAt(2), 'next', 'split')).toBe(1);
    expect(search.find(layout.positionAt(4), 'next', 'split')).toBeNull();
    expect(search.find(layout.positionAt(-1), 'previous', 'split')).toBeNull();
  });

  it('finds the next hit from inside an inserted block in unified mode', async () => {
    const comparison = await compare('x\ny\n', 'x\nhit 1\nfoo\nbar\nhit 2\nbaz\ny\n');
    const search = await TextSearch.run(comparison, 'hit', false, immediateContext());
    const layout = layoutOf(comparison, { mode: 'unified' });
    // rows: x, +hit 1, +foo, +bar, +hit 2, +baz, y
    expect(search.find(layout.positionAt(2), 'next', 'unified')).toBe(1);
    expect(search.find(layout.positionAt(2), 'previous', 'unified')).toBe(0);
    expect(search.find(layout.positionAt(5), 'next', 'unified')).toBeNull();
  });

  it('steps from every row to the first hit at or below it, in both modes (random texts)', async () => {
    let seed = 3;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return Math.floor((seed / 0x7fffffff) * n);
    };
    const words = ['hit one', 'plain', 'hit two', 'other text', 'something else entirely', 'hit three x', 'q'];
    const text = () => Array.from({ length: random(15) }, () => words[random(words.length)]).join('\n') + '\n';
    for (let round = 0; round < 60; round++) {
      const comparison = await compare(text(), text());
      const search = await TextSearch.run(comparison, 'hit', false, immediateContext());
      for (const mode of ['split', 'unified'] as const) {
        const layout = layoutOf(comparison, { mode, context: Infinity });
        const hitRows = Array.from({ length: search.total }, (_, k) => {
          const hit = search.hit(k, mode);
          return hit ? layout.rowOf(hit.block, hit.offset, hit.side === 'b' ? 'b' : 'a').row : -1;
        });
        for (let row = 0; row < layout.totalRows; row++) {
          const expected = hitRows.findIndex((hitRow) => hitRow >= row);
          expect(search.find(layout.positionAt(row), 'next', mode) ?? -1).toBe(expected);
        }
      }
    }
  });
});

describe('ChangeList', () => {
  it('lists every change with short snippets', async () => {
    const a = '  {\n    "name": "Product 10", "price": 30, "active": true },\n  keep\n  gone\n';
    const b = '  {\n    "name": "Product 10", "price": 31, "active": true },\n  keep\n';
    const list = new ChangeList(await compare(a, b));
    expect(list.count).toBe(2);
    const [first, second] = await list.page(0, 10);
    expect(first).toMatchObject({ number: 1, kind: 'replace', aStart: 1, aEnd: 2, bStart: 1, bEnd: 2 });
    expect(first?.a?.map((part) => part.text).join('')).toBe('…"Product 10", "price": 30, "active": true },');
    expect(first?.b?.find((part) => part.changed)?.text).toBe('31');
    expect(second).toMatchObject({ number: 2, kind: 'delete', b: null, a: [{ text: 'gone', changed: false }] });
    expect(await list.page(5, 10)).toEqual([]);
  });

  it('cuts long unchanged runs around the changed words', () => {
    const long = 'x'.repeat(100);
    const parts = compactParts(
      [
        { text: long, changed: false },
        { text: 'A', changed: true },
        { text: long, changed: false },
        { text: 'B', changed: true },
        { text: long, changed: false },
      ],
      5,
    );
    expect(parts.map((part) => (part.gap ? '…' : part.text)).join('')).toBe('…xxxxxAxxxxx…xxxxxBxxxxx…');
  });
});
