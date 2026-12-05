import { describe, expect, it } from 'vitest';
import { analyzeTablePatterns, tableHeatmap } from '../../analyze/table.ts';
import { describeFinding } from '../../analyze/patterns.ts';
import { parseCsvTable } from '../../formats/csv/table.ts';
import { immediateContext } from '../../model/task.ts';
import { compareTableFiles } from './compare.ts';
import { DEFAULT_TABLE_DIFF_OPTIONS, diffTables, type TableDiffOptions } from './diff.ts';
import { exportTable } from './export.ts';
import { suggestKeyColumn } from './keys.ts';
import { CELL, TableView } from './view.ts';

const csv = (rows: string[][]) => rows.map((row) => row.join(',')).join('\n');
const HEADER = ['sku', 'name', 'price'];
const ROWS = Array.from({ length: 20 }, (_, i) => [`S${i}`, `item ${i}`, `${(10 + i).toFixed(2)}`]);

async function view(a: string, b: string, options: Partial<TableDiffOptions> = {}) {
  const tableA = parseCsvTable(a);
  const tableB = parseCsvTable(b);
  const full = { ...DEFAULT_TABLE_DIFF_OPTIONS, ...options };
  const diff = await diffTables(tableA, tableB, full, immediateContext());
  return { view: new TableView(diff, tableA, tableB), tableA, tableB, options: full };
}

describe('table view', () => {
  it('numbers column changes first, then cells and rows in row order', async () => {
    const a = csv([
      ['id', 'v', 'old'],
      ['1', 'a', 'x'],
      ['2', 'b', 'x'],
      ['3', 'c', 'x'],
    ]);
    const b = csv([
      ['id', 'v', 'new'],
      ['1', 'A', 'y'],
      ['3', 'c', 'y'],
      ['4', 'd', 'y'],
    ]);
    const { view: table } = await view(a, b, { keyColumns: ['id'] });
    const entries = table.changes(0, 100, 'all', null);
    expect(
      entries.map((entry) => `${entry.number} ${entry.kind} ${entry.target} ${entry.row} ${entry.column}`),
    ).toEqual([
      '1 removed column null old',
      '2 added column null new',
      '3 changed cell 1 v',
      '4 removed row 2 null',
      '5 added row 4 null',
    ]);
    expect(entries[2]).toMatchObject({ a: 'a', b: 'A' });
    expect(entries[3]?.a).toBe('2 · b · x');
    expect(table.counts()).toEqual({ changed: 1, added: 2, removed: 2 });
    expect(table.changes(0, 10, 'added', null).map((entry) => entry.number)).toEqual([2, 5]);
    expect(table.locate(4)).toEqual({ merged: 1, column: -1 });
  });

  it('leaves an ignored added or removed column out of the changes and shows its cells as ignored', async () => {
    const { view: table } = await view('id,old,v\n1,x,a', 'id,v,new\n1,b,y', { ignoreColumns: ['old', 'new'] });
    expect(table.diff.columns.map((column) => column.name)).toEqual(['id', 'old', 'v', 'new']);
    expect(table.changeCount).toBe(1);
    expect(table.counts()).toEqual({ changed: 1, added: 0, removed: 0 });
    expect(table.columns().map((column) => column.change)).toEqual([null, null, null, null]);
    const [row] = table.layout(false, new Set()).rows(0, 1, [0, 1, 2, 3]);
    expect(row?.kind === 'row' && row.cells.map((cell) => cell.state)).toEqual([
      CELL.SAME,
      CELL.IGNORED,
      CELL.CHANGED,
      CELL.IGNORED,
    ]);
    expect(analyzeTablePatterns(table).groups.map((group) => group.display)).toEqual(['v']);
  });

  it('folds unchanged rows except one around each change, and shows cell states', async () => {
    const changed = ROWS.map((row) => [...row]);
    (changed[10] as string[])[2] = '99.00';
    const { view: table } = await view(csv([HEADER, ...ROWS]), csv([HEADER, ...changed]));
    const layout = table.layout(true, new Set());
    const rows = layout.rows(0, 100, [0, 2]);
    expect(rows.map((row) => (row.kind === 'fold' ? `fold ${row.count}` : `row ${row.b}`))).toEqual([
      'fold 9',
      'row 11',
      'row 12',
      'row 13',
      'fold 8',
    ]);
    const changedRow = rows[2];
    expect(changedRow?.kind === 'row' && changedRow.cells).toEqual([
      { value: 'S10', state: CELL.SAME },
      { value: '99.00', old: '20.00', state: CELL.CHANGED },
    ]);
    expect(changedRow?.kind === 'row' && changedRow.change).toBe(1);
    expect(layout.rowOf(10)).toBe(2);
    expect(layout.rowOf(3)).toBe(-1);
    // an expanded fold shows its rows; all rows without "changes only"
    expect(table.layout(true, new Set([0])).totalRows).toBe(13);
    expect(table.layout(false, new Set()).totalRows).toBe(20);
    expect([...layout.ruler(5)]).toEqual([0, 0, 4, 0, 0]);
  });
});

describe('table analyses', () => {
  it('groups changes per column with the tree detectors', async () => {
    const raised = ROWS.map(([sku, name, price]) => [sku, name, (Number(price) * 1.05).toFixed(2)] as string[]);
    (raised[3] as string[])[1] = 'renamed';
    const { view: table } = await view(csv([HEADER, ...ROWS]), csv([HEADER, ...raised.slice(1)]), {
      keyColumns: ['sku'],
    });
    const { groups, members } = analyzeTablePatterns(table);
    expect(groups.map((group) => `${group.count} ${group.kind} ${group.display}`)).toEqual([
      '19 changed price',
      '1 changed name',
      '1 removed rows',
    ]);
    const [price] = groups;
    expect(price && describeFinding(price.findings[0] as never, price.count)).toBe('all +5.0 %');
    // the removed row S0 is change 1 (index 0); S3's name comes before its price
    expect(members[1]).toEqual([3]);

    const heatmap = tableHeatmap(table, 4);
    expect(heatmap).toMatchObject({ buckets: 4, rowsPerBucket: 5, columns: 3 });
    expect(heatmap.removed[0]).toBe(1);
    expect([...heatmap.changed].filter((_, i) => i % 3 === 2)).toEqual([4, 5, 5, 5]);
  });

  it('suggests a key column when rows were inserted or re-sorted', async () => {
    const inserted = [ROWS[0] as string[], ['S99', 'new', '1.00'], ...ROWS.slice(1)].map((row) => [...row]);
    inserted.forEach((row) => (row[2] = `${row[2]}0`));
    const { view: table, tableA, tableB, options } = await view(csv([HEADER, ...ROWS]), csv([HEADER, ...inserted]));
    expect(suggestKeyColumn(table.diff, tableA, tableB, options)).toEqual({ column: 'sku', mismatched: 19 });
    const keyed = await view(csv([HEADER, ...ROWS]), csv([HEADER, ...inserted]), { keyColumns: ['sku'] });
    expect(suggestKeyColumn(keyed.view.diff, keyed.tableA, keyed.tableB, keyed.options)).toBeNull();
  });

  it('exports every change with its full values', async () => {
    const a = csv([
      ['id', 'v'],
      ['1', '=1+1'],
      ['2', 'b'],
    ]);
    const b = csv([
      ['id', 'v'],
      ['1', '-5'],
      ['3', '"c,d"'],
    ]);
    const { view: table } = await view(a, b, { keyColumns: ['id'] });
    const json = JSON.parse(await exportTable(table, 'json', { a: 'a.csv', b: 'b.csv' }, {}).text()) as {
      changes: unknown[];
    };
    expect(json.changes).toEqual([
      { kind: 'changed', target: 'cell', row: '1', column: 'v', a: '=1+1', b: '-5' },
      { kind: 'removed', target: 'row', row: '2', column: null, a: { id: '2', v: 'b' }, b: null },
      { kind: 'added', target: 'row', row: '3', column: null, a: null, b: { id: '3', v: 'c,d' } },
    ]);
    const bytes = new Uint8Array(await exportTable(table, 'csv', { a: 'a', b: 'b' }, {}).arrayBuffer());
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    expect(text.split('\r\n')).toEqual([
      '﻿number,kind,target,row,column,a,b',
      "1,changed,cell,1,v,'=1+1,-5",
      '2,removed,row,2,,"{""id"":""2"",""v"":""b""}",',
      '3,added,row,3,,,"{""id"":""3"",""v"":""c,d""}"',
      '',
    ]);
  });
});

describe('compareTableFiles', () => {
  it('reads both sides alike and summarizes', async () => {
    const a = new Blob(['id;name\n1;a\n2;b\n']);
    const b = new Blob(['id,name\r\n2,b\r\n1,A\r\n']);
    const result = await compareTableFiles(
      a,
      b,
      { a: ';', b: ',' },
      { header: 'auto', options: { ...DEFAULT_TABLE_DIFF_OPTIONS, keyColumns: ['id'] }, formulas: false },
      immediateContext(),
    );
    expect(result?.summary).toMatchObject({
      header: true,
      changes: 1,
      a: { delimiter: ';', rows: 2, columns: 2 },
      b: { delimiter: ',', rows: 2 },
      suggestion: null,
    });
  });
});
