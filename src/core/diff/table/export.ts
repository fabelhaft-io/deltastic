import { cellOf, type Table } from '../../model/table.ts';
import type { TableColumn } from './diff.ts';
import type { TableView } from './view.ts';

/**
 * The changes of a table comparison as a file: JSON (every change with its full values: a cell's values, a row as
 * an object of its cells, a column's name) or CSV (one row per change, for spreadsheets; RFC 4180 with a BOM).
 */

export type TableExportFormat = 'json' | 'csv';

interface ExportedChange {
  kind: 'changed' | 'added' | 'removed';
  target: 'cell' | 'row' | 'column';
  /** the row's label (key value(s), or `row N`) */
  row: string | null;
  column: string | null;
  a: string | Record<string, string> | null;
  b: string | Record<string, string> | null;
}

function rowObject(table: Table, row: number, columns: TableColumn[], side: 'a' | 'b'): Record<string, string> {
  const object: Record<string, string> = {};
  for (const column of columns) {
    if (column[side] >= 0) {
      object[column.name] = cellOf(table.rows[row], column[side]);
    }
  }
  return object;
}

/** Every change with its full values, in change order. */
function eachExported(view: TableView, visit: (change: ExportedChange) => void): void {
  const { diff, a, b } = view;
  view.eachChange((_, merged, columnIndex) => {
    const column = diff.columns[columnIndex];
    if (merged < 0 && column) {
      const added = column.state === 'added';
      visit({ kind: added ? 'added' : 'removed', target: 'column', row: null, column: column.name, a: null, b: null });
      return;
    }
    const rowA = diff.rowA[merged] as number;
    const rowB = diff.rowB[merged] as number;
    const row = view.rowLabel(merged);
    if (!column) {
      const added = rowA < 0;
      visit({
        kind: added ? 'added' : 'removed',
        target: 'row',
        row,
        column: null,
        a: added ? null : rowObject(a, rowA, diff.columns, 'a'),
        b: added ? rowObject(b, rowB, diff.columns, 'b') : null,
      });
      return;
    }
    visit({
      kind: 'changed',
      target: 'cell',
      row,
      column: column.name,
      a: cellOf(a.rows[rowA], column.a),
      b: cellOf(b.rows[rowB], column.b),
    });
  });
}

export function exportTable(
  view: TableView,
  format: TableExportFormat,
  names: { a: string; b: string },
  options: unknown,
): Blob {
  const parts: string[] = [];
  let buffer = '';
  const write = (text: string) => {
    buffer += text;
    if (buffer.length >= 65536) {
      parts.push(buffer);
      buffer = '';
    }
  };
  if (format === 'json') {
    write(
      `{"a":${JSON.stringify(names.a)},"b":${JSON.stringify(names.b)},"options":${JSON.stringify(options)},` +
        `"stats":${JSON.stringify(view.diff.stats)},"changes":[`,
    );
    let first = true;
    eachExported(view, (change) => {
      write(`${first ? '' : ','}\n${JSON.stringify(change)}`);
      first = false;
    });
    write('\n]}\n');
  } else {
    write('﻿number,kind,target,row,column,a,b\r\n');
    let number = 0;
    const value = (cell: ExportedChange['a']) =>
      cell === null ? '' : typeof cell === 'string' ? cell : JSON.stringify(cell);
    eachExported(view, (change) => {
      const fields = [
        String(++number),
        change.kind,
        change.target,
        change.row ?? '',
        change.column ?? '',
        value(change.a),
        value(change.b),
      ];
      write(`${fields.map(csvField).join(',')}\r\n`);
    });
  }
  parts.push(buffer);
  return new Blob(parts, { type: format === 'json' ? 'application/json' : 'text/csv' });
}

const NUMBER = /^[-+]?\d[\d.,]*(?:[eE][-+]?\d+)?$/;

/**
 * RFC 4180 quoting. A value that a spreadsheet would read as a formula (starting with `=`, `@`, tab, CR, or `+` /
 * `-` without being a number) gets a leading `'`, so opening the export can't run anything; numbers stay as written.
 */
function csvField(text: string): string {
  const formula = /^[=@\t\r]/.test(text) || (/^[+-]/.test(text) && !NUMBER.test(text));
  const safe = formula ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
