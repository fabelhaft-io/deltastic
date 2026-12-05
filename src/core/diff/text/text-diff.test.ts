import { describe, expect, it } from 'vitest';
import { splitLines } from '../../formats/text/lines.ts';
import { MemoryLines } from '../../formats/text/source.ts';
import type { TextFile } from '../../formats/text/read.ts';
import { immediateContext } from '../../model/task.ts';
import type { DiffBlock } from '../sequence.ts';
import { compareTextFiles, DEFAULT_TEXT_DIFF_OPTIONS, normalizeLine, type TextDiffOptions } from './compare.ts';
import { RULER, TextLayout, type LayoutOptions, type Row } from './layout.ts';
import { diffWords } from './words.ts';

function textFile(text: string): TextFile {
  const { lines, eols } = splitLines(text);
  return { encoding: 'utf-8', bom: false, lines, eols, sizeBytes: text.length };
}

function compare(a: string, b: string, options: Partial<TextDiffOptions> = {}) {
  return compareTextFiles(textFile(a), textFile(b), { ...DEFAULT_TEXT_DIFF_OPTIONS, ...options }, immediateContext());
}

function layout(comparison: Awaited<ReturnType<typeof compare>>, options: Partial<LayoutOptions> = {}) {
  return new TextLayout(comparison, { mode: 'split', context: 3, expanded: new Set(), ...options });
}

/** Compact rendering of rows for assertions: `=` equal, `-` delete, `+` insert, `~` replace, `…n` fold. */
function render(rows: Row[]): string[] {
  return rows.map((row) => {
    if (row.type === 'fold') {
      return `…${row.hidden}`;
    }
    const sign = { equal: '=', delete: '-', insert: '+', replace: '~' }[row.kind];
    return `${sign} ${row.a?.text ?? '·'} | ${row.b?.text ?? '·'}`;
  });
}

const numbered = (count: number, change?: (i: number) => string | null) =>
  Array.from({ length: count }, (_, i) => change?.(i) ?? `line ${i + 1}`)
    .filter((line) => line !== '')
    .join('\n');

describe('compareTextFiles', () => {
  it('counts added, removed and modified lines', async () => {
    const { summary } = await compare('a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n');
    expect(summary.stats).toEqual({ added: 1, removed: 0, modified: 1, changes: 2 });
    expect(summary.a).toMatchObject({ lines: 4, lineEndings: 'LF', finalNewline: true });
    expect(summary.exact).toBe(true);
  });

  it('ignores line endings by default but can compare them', async () => {
    expect((await compare('a\r\nb\r\n', 'a\nb')).summary.stats.changes).toBe(0);
    // both lines differ, each a change of its own
    expect((await compare('a\r\nb\r\n', 'a\nb', { ignoreLineEndings: false })).summary.stats.changes).toBe(2);
  });

  it('applies whitespace and case options', async () => {
    expect((await compare('a b  \n', 'a b\n')).summary.stats.changes).toBe(1);
    expect((await compare('a b  \n', 'a b\n', { whitespace: 'trailing' })).summary.stats.changes).toBe(0);
    expect((await compare('a b\n', 'ab\n', { whitespace: 'all' })).summary.stats.changes).toBe(0);
    expect((await compare('Hello\n', 'hello\n', { ignoreCase: true })).summary.stats.changes).toBe(0);
    expect(normalizeLine(' A ', 1, { whitespace: 'all', ignoreCase: true, ignoreLineEndings: true })).toBe('a');
  });
});

describe('TextLayout', () => {
  it('folds unchanged runs, keeping the context around changes', async () => {
    const comparison = await compare(
      numbered(20),
      numbered(20, (i) => (i === 9 ? 'changed' : null)),
    );
    const view = layout(comparison);
    expect(render(await view.rows(0, view.totalRows))).toEqual([
      '…6',
      '= line 7 | line 7',
      '= line 8 | line 8',
      '= line 9 | line 9',
      '~ line 10 | changed',
      '= line 11 | line 11',
      '= line 12 | line 12',
      '= line 13 | line 13',
      '…7',
    ]);
    expect([...view.changeRows]).toEqual([4]);
  });

  it('shows everything with an infinite context, or a fold when it is expanded', async () => {
    const comparison = await compare(
      numbered(20),
      numbered(20, (i) => (i === 9 ? 'changed' : null)),
    );
    expect(layout(comparison, { context: Infinity }).totalRows).toBe(20);
    // the first fold (6 lines) unfolded: 9 lines + the change + 3 context lines + the last fold
    expect(layout(comparison, { expanded: new Set([0]) }).totalRows).toBe(14);
  });

  it('folds identical files completely', async () => {
    const comparison = await compare(numbered(50), numbered(50));
    expect(render(await layout(comparison).rows(0, 10))).toEqual(['…50']);
  });

  it('pairs replaced lines side by side in split mode and stacks them in unified mode', async () => {
    const paired = await compare('x\na\nb\ny\n', 'x\nA\ny\n');
    // a small block is aligned: a pairs with A (case only), b has no partner and is removed
    expect(render(await layout(paired, { context: Infinity }).rows(0, 10))).toEqual([
      '= x | x',
      '~ a | A',
      '- b | ·',
      '= y | y',
    ]);
    // consecutive modified lines are changes of their own: unified shows old / new line by line
    const consecutive = await compare('x\nprice = 1\nname = a\ny\n', 'x\nprice = 2\nname = b\ny\n');
    expect(consecutive.summary.stats).toEqual({ added: 0, removed: 0, modified: 2, changes: 2 });
    expect(render(await layout(consecutive, { context: Infinity, mode: 'unified' }).rows(0, 10))).toEqual([
      '= x | x',
      '~ price = 1 | ·',
      '~ · | price = 2',
      '~ name = a | ·',
      '~ · | name = b',
      '= y | y',
    ]);
    // a replaced block with more lines on one side (as blocks of more than SPLIT_MAX pairs stay), laid out
    const comparison = {
      ...paired,
      blocks: [
        { kind: 'equal', aStart: 0, aEnd: 1, bStart: 0, bEnd: 1 },
        { kind: 'replace', aStart: 1, aEnd: 3, bStart: 1, bEnd: 2 },
        { kind: 'equal', aStart: 3, aEnd: 4, bStart: 2, bEnd: 3 },
      ] satisfies DiffBlock[],
    };
    expect(render(await layout(comparison, { context: Infinity }).rows(0, 10))).toEqual([
      '= x | x',
      '~ a | A',
      '~ b | ·',
      '= y | y',
    ]);
    expect(render(await layout(comparison, { context: Infinity, mode: 'unified' }).rows(0, 10))).toEqual([
      '= x | x',
      '~ a | ·',
      '~ b | ·',
      '~ · | A',
      '= y | y',
    ]);
  });

  it('serves any page of rows consistently with the whole', async () => {
    const comparison = await compare(
      numbered(300, (i) => (i % 37 === 0 ? `old ${i}` : null)),
      numbered(300, (i) => (i % 37 === 0 ? `new ${i}` : i % 53 === 0 ? '' : null)),
    );
    for (const mode of ['split', 'unified'] as const) {
      const view = layout(comparison, { mode });
      const all = render(await view.rows(0, view.totalRows));
      expect(all).toHaveLength(view.totalRows);
      for (const [from, count] of [
        [0, 5],
        [7, 13],
        [view.totalRows - 3, 10],
      ] as const) {
        expect(render(await view.rows(from, count))).toEqual(all.slice(from, from + count));
      }
    }
  });

  it('navigates between changes', async () => {
    const comparison = await compare(
      numbered(40),
      numbered(40, (i) => (i === 5 || i === 30 ? 'x' : null)),
    );
    const view = layout(comparison);
    const [first, second] = [...view.changeRows] as [number, number];
    expect(view.navigate(-1, 'next')).toEqual({ row: first, number: 1 });
    expect(view.navigate(first, 'next')).toEqual({ row: second, number: 2 });
    expect(view.navigate(second, 'next')).toBeNull();
    expect(view.navigate(second, 'previous')).toEqual({ row: first, number: 1 });
    expect(view.navigate(first, 'previous')).toBeNull();
  });

  it('marks changes in the overview ruler', async () => {
    const comparison = await compare(
      numbered(100),
      numbered(100, (i) => (i === 50 ? 'x' : null)),
      {},
    );
    const view = layout(comparison, { context: Infinity });
    const ruler = view.ruler(10);
    expect([...ruler]).toEqual([0, 0, 0, 0, 0, RULER.REPLACE, 0, 0, 0, 0]);
  });

  it('cuts long lines in rows and delivers them in full as detail', async () => {
    const long = 'word '.repeat(1000);
    const comparison = await compare(`${long}end\n`, `${long}END\n`);
    const view = layout(comparison);
    const [row] = await view.rows(0, 1);
    expect(row?.type === 'line' && row.a).toMatchObject({ cut: 4003 });
    const detail = await view.lineDetail(0, 0);
    expect(detail.b?.text).toHaveLength(5003);
    expect(detail.b?.parts?.at(-1)).toEqual({ text: 'END', changed: true });
  });

  it('marks lines that were not read back in full (index mode) and counts the rest as cut', async () => {
    // the first line changed, so nothing is folded
    const comparison = await compare('x\nlong line start\n', 'y\nlong line start\n');
    /** A source that read back only the start of line 1, as index mode does with very long lines. */
    class Partial extends MemoryLines {
      override unread(index?: number): number {
        return index === 1 ? 5_000_000 : 0;
      }
    }
    comparison.a.lines = new Partial(['x', 'long line start']);
    const view = layout(comparison, { context: Infinity });
    const [first, second] = await view.rows(0, 2);
    expect(first?.type === 'line' && first.a).toEqual({ index: 0, text: 'x', cut: 0 });
    expect(second?.type === 'line' && second.a).toMatchObject({
      text: 'long line start',
      cut: 5_000_000,
      partial: true,
    });
    expect((await view.lineDetail(1, 1)).a).toMatchObject({ cut: 5_000_000, partial: true });
  });
});

describe('diffWords', () => {
  it('marks the changed words only', async () => {
    const result = await diffWords('the quick brown fox', 'the quick red fox', DEFAULT_TEXT_DIFF_OPTIONS);
    expect(result?.a).toEqual([
      { text: 'the quick ', changed: false },
      { text: 'brown', changed: true },
      { text: ' fox', changed: false },
    ]);
    expect(result?.b).toEqual([
      { text: 'the quick ', changed: false },
      { text: 'red', changed: true },
      { text: ' fox', changed: false },
    ]);
  });

  it('gives up on unrelated lines', async () => {
    expect(await diffWords('completely different', 'nothing alike here', DEFAULT_TEXT_DIFF_OPTIONS)).toBeNull();
  });

  it('respects the case option', async () => {
    const result = await diffWords('Hello World x', 'hello world y', {
      ...DEFAULT_TEXT_DIFF_OPTIONS,
      ignoreCase: true,
    });
    expect(result?.a.filter((part) => part.changed).map((part) => part.text)).toEqual(['x']);
  });

  it('ignores only trailing whitespace in trailing mode, as the line comparison does', async () => {
    const options = { ...DEFAULT_TEXT_DIFF_OPTIONS, whitespace: 'trailing' } as const;
    // the lines differ (inner whitespace counts), so a changed part must show
    expect(normalizeLine('a  b', 1, options)).not.toBe(normalizeLine('a b', 1, options));
    const inner = await diffWords('a  b', 'a b', options);
    expect(inner?.a.filter((part) => part.changed).map((part) => part.text)).toEqual(['  ']);
    // trailing whitespace alone is no change
    const trailing = await diffWords('a b  ', 'a b', options);
    expect(trailing?.a.some((part) => part.changed)).toBe(false);
  });
});
