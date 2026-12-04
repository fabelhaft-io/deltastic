import { describe, expect, it } from 'vitest';
import { parseJson } from '../../formats/json/parse.ts';
import { immediateContext } from '../../model/task.ts';
import { DEFAULT_TREE_DIFF_OPTIONS, type TreeDiffOptions } from '../../normalize/tree.ts';
import { RULER } from '../text/layout.ts';
import { diffTrees } from './diff.ts';
import { TreeView, type TreeRow } from './view.ts';

async function view(a: string, b: string, options: Partial<TreeDiffOptions> = {}) {
  const rootA = parseJson(a);
  const rootB = parseJson(b);
  const diff = await diffTrees(rootA, rootB, { ...DEFAULT_TREE_DIFF_OPTIONS, ...options }, immediateContext());
  return new TreeView(diff, rootA, rootB);
}

/** Rows as short strings: indentation, sign, label, values. */
function lines(rows: TreeRow[]): string[] {
  return rows.map((row) => {
    const indent = '  '.repeat(row.depth);
    switch (row.kind) {
      case 'branch':
        return `${indent}${row.label} (${row.count})`;
      case 'unchanged':
        return `${indent}… ${row.count}`;
      case 'changed':
        return `${indent}~ ${row.label}: ${row.a ?? ''} -> ${row.b ?? ''}`;
      case 'added':
        return `${indent}+ ${row.label}: ${row.b ?? ''}`;
      case 'removed':
        return `${indent}- ${row.label}: ${row.a ?? ''}`;
      case 'moved':
        return `${indent}↕ ${row.label} <- ${row.from ?? ''}`;
    }
  });
}

const allRows = (tree: TreeView, collapsed: number[] = []) => {
  const layout = tree.layout(new Set(collapsed));
  return layout.rows(0, layout.totalRows);
};

describe('tree view', () => {
  it('shows only the paths to the changes, with the unchanged members counted', async () => {
    const tree = await view(
      '{"name": "x", "address": {"city": "Berlin", "zip": "1", "street": "A"}, "tags": [1, 2, 3]}',
      '{"name": "x", "address": {"city": "Hamburg", "zip": "1", "street": "A"}, "tags": [1, 2, 3], "note": "n"}',
    );
    expect(lines(allRows(tree))).toEqual([
      '$ (2)',
      '  address (1)',
      '    ~ city: "Berlin" -> "Hamburg"',
      '    … 2',
      '  + note: "n"',
      '  … 2',
    ]);
  });

  it('keeps a removed element apart from the element now at its index', async () => {
    const tree = await view(
      '[{"id": 1, "p": 10}, {"id": 2, "p": 20}, {"id": 3, "p": 30}]',
      '[{"id": 1, "p": 10}, {"id": 3, "p": 31}]',
      { arrays: [{ path: '', mode: 'key', key: 'id' }] },
    );
    // B's elements in order, then what only A had
    expect(lines(allRows(tree))).toEqual([
      '$ (2)',
      '  [1] (1)',
      '    ~ p: 30 -> 31',
      '    … 1',
      '  - [1]: {"id": 2, "p": 20}',
      '  … 1',
    ]);
    expect(tree.changes(0, 10, 'all').map((entry) => entry.display)).toEqual(['$[1].p', '$[1]']);
  });

  it('collapses branches, finds the node of a change and its row', async () => {
    const tree = await view('{"a": {"b": {"c": 1}}, "d": 1}', '{"a": {"b": {"c": 2}}, "d": 2}');
    expect(tree.changeCount).toBe(2);
    const found = tree.nodeOf(1);
    expect(found).not.toBeNull();
    const { node, ancestors } = found as { node: number; ancestors: number[] };
    expect(ancestors).toHaveLength(3); // b, a, $

    const open = tree.layout(new Set());
    expect(open.rowOf(node)).toBe(3);
    const closed = tree.layout(new Set([ancestors[1] as number]));
    expect(closed.rowOf(node)).toBe(-1);
    expect(lines(closed.rows(0, closed.totalRows))).toEqual(['$ (2)', '  a (1)', '  ~ d: 1 -> 2']);
    expect(tree.nodeOf(3)).toBeNull();
  });

  it('filters the change list by kind and keeps the numbers', async () => {
    const tree = await view('{"a": 1, "b": 2, "c": 3}', '{"a": 9, "c": 3, "d": 4}');
    expect(tree.counts()).toEqual({ changed: 1, added: 1, removed: 1, moved: 0 });
    expect(tree.changes(0, 10, 'all').map((entry) => `${entry.number} ${entry.kind} ${entry.display}`)).toEqual([
      '1 changed $.a',
      '2 added $.d',
      '3 removed $.b',
    ]);
    expect(tree.changes(0, 10, 'removed').map((entry) => entry.number)).toEqual([3]);
    expect(tree.changes(0, 10, 'moved')).toEqual([]);
  });

  it('marks the ruler by kind', async () => {
    const tree = await view('{"a": 1, "b": 2}', '{"a": 9, "c": 3}');
    // rows: $, ~a, +c, -b
    expect(Array.from(tree.layout(new Set()).ruler(4))).toEqual([0, RULER.REPLACE, RULER.INSERT, RULER.DELETE]);
  });

  it('handles changes deep down', async () => {
    const depth = 20_000;
    const tree = await view(`${'['.repeat(depth)}1${']'.repeat(depth)}`, `${'['.repeat(depth)}2${']'.repeat(depth)}`);
    const layout = tree.layout(new Set());
    expect(layout.totalRows).toBe(depth + 1);
    expect(lines(layout.rows(depth, 1))[0]?.trim()).toBe('~ [0]: 1 -> 2');
  });
});
