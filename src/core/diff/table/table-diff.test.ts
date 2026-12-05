import { describe, expect, it } from 'vitest';
import { parseCsvTable } from '../../formats/csv/table.ts';
import { immediateContext } from '../../model/task.ts';
import { DEFAULT_TABLE_DIFF_OPTIONS, diffTables, ROW, type TableDiff, type TableDiffOptions } from './diff.ts';

async function diff(a: string, b: string, options: Partial<TableDiffOptions> = {}): Promise<TableDiff> {
  return diffTables(
    parseCsvTable(a),
    parseCsvTable(b),
    { ...DEFAULT_TABLE_DIFF_OPTIONS, ...options },
    immediateContext(),
  );
}

/** The changes as text: `~ <row A>/<row B> <column>` per changed cell, `+ <row B>` / `- <row A>` per row. */
function describe_(result: TableDiff): string[] {
  const lines: string[] = [];
  for (const column of result.columns) {
    if (column.state !== 'same') {
      lines.push(`${column.state === 'added' ? '+' : '-'} column ${column.name}`);
    }
  }
  for (let r = 0; r < result.state.length; r++) {
    const state = result.state[r];
    if (state === ROW.ADDED) {
      lines.push(`+ row ${result.rowB[r]}`);
    } else if (state === ROW.REMOVED) {
      lines.push(`- row ${result.rowA[r]}`);
    } else if (state === ROW.CHANGED) {
      for (let c = result.cellStart[r] as number; c < (result.cellStart[r + 1] as number); c++) {
        lines.push(`~ ${result.rowA[r]}/${result.rowB[r]} ${result.columns[result.cellColumns[c] as number]?.name}`);
      }
    }
  }
  return lines;
}

describe('CSV as a table', () => {
  it('reads a header row, numbers missing names and makes repeated names unique', () => {
    const table = parseCsvTable('id,name,name,\n1,a,b,c,extra\n\n2,"x\ny",z\n');
    expect(table.header).toBe(true);
    expect(table.columns).toEqual(['id', 'name', 'name (2)', 'column 4', 'column 5']);
    expect(table.rows).toEqual([
      ['1', 'a', 'b', 'c', 'extra'],
      ['2', 'x\ny', 'z'],
    ]);
    expect([...table.lines]).toEqual([2, 4]);
  });

  it('numbers the columns without a header row, or if told so', () => {
    expect(parseCsvTable('1,2\n3,4').columns).toEqual(['column 1', 'column 2']);
    const forced = parseCsvTable('a,b\nc,d', ',', 'no');
    expect(forced.header).toBe(false);
    expect(forced.rows.length).toBe(2);
    expect(parseCsvTable('1;2\n3;4', ';', 'yes').columns).toEqual(['1', '2']);
  });
});

describe('table diff', () => {
  const csv = (rows: string[][]) => rows.map((row) => row.join(',')).join('\n');
  const header = ['sku', 'name', 'price'];
  const rows = Array.from({ length: 6 }, (_, i) => [`S${i}`, `item ${i}`, `${10 + i}.00`]);

  it('reports exactly the changed cell of re-sorted rows matched by a key column', async () => {
    const changed = rows.map((row) => [...row]).reverse();
    (changed[2] as string[])[2] = '99.00';
    const result = await diff(csv([header, ...rows]), csv([header, ...changed]), { keyColumns: ['sku'] });
    expect(describe_(result)).toEqual(['~ 3/2 price']);
    expect(result.stats).toMatchObject({ rowsChanged: 1, cellsChanged: 1, rowsAdded: 0, rowsRemoved: 0 });
    expect(result.columns.find((column) => column.name === 'price')?.changed).toBe(1);
  });

  it('aligns rows by position like lines: an inserted row is one addition', async () => {
    const inserted = [...rows.slice(0, 2), ['S9', 'new', '1.00'], ...rows.slice(2)].map((row) => [...row]);
    (inserted[4] as string[])[1] = 'renamed';
    const result = await diff(csv([header, ...rows]), csv([header, ...inserted]));
    expect(describe_(result)).toEqual(['+ row 2', '~ 3/4 name']);
    expect(result.exact).toBe(true);
  });

  it('matches columns by name: added, removed and re-ordered columns', async () => {
    const result = await diff('a,b,c\n1,2,3\n4,5,6', 'c,a,d\n3,1,x\n6,9,y');
    expect(result.columns.map((column) => `${column.name} ${column.state}`)).toEqual([
      'c same',
      'a same',
      'b removed',
      'd added',
    ]);
    expect(describe_(result)).toEqual(['- column b', '+ column d', '~ 1/1 a']);
  });

  it('ignores columns, case and surrounding whitespace if asked', async () => {
    const a = 'id,name,updated\n1,Alpha,2024-01-01\n2,Beta,2024-01-01';
    const b = 'id,name,updated\n1, alpha ,2025-06-30\n2,Beta,2025-06-30';
    expect(describe_(await diff(a, b))).toEqual(['~ 0/0 name', '~ 0/0 updated', '~ 1/1 updated']);
    const quiet = await diff(a, b, { ignoreColumns: ['updated'], ignoreCase: true, trimWhitespace: true });
    expect(describe_(quiet)).toEqual([]);
    expect(quiet.columns.find((column) => column.name === 'updated')?.ignored).toBe(true);
  });

  it('places removed rows near their place, pairs repeated keys in order and reports unknown key columns', async () => {
    const a = 'k,v\n1,a\n2,b\n2,c\n3,d';
    const b = 'k,v\n3,d\n2,b\n1,a\n2,x';
    const result = await diff(a, b, { keyColumns: ['k', 'missing'] });
    expect(result.keyColumns).toEqual(['k']);
    expect(result.unknownKeys).toEqual(['missing']);
    expect(result.duplicateKeys).toEqual({ a: 1, b: 1 });
    expect(describe_(result)).toEqual(['~ 2/3 v']);

    const removed = await diff(a, 'k,v\n3,d\n1,a', { keyColumns: ['k'] });
    // 2 and 2 follow 1 in A, and 1 is B's second row
    expect([...removed.rowA]).toEqual([3, 0, 1, 2]);
    expect(describe_(removed)).toEqual(['- row 1', '- row 2']);
  });
});
