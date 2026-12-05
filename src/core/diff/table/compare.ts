import { readCsvTable, type CsvTable, type HeaderSetting } from '../../formats/csv/table.ts';
import { detectFormat, readHead, type TextFormat } from '../../formats/detect.ts';
import type { TextEncoding } from '../../formats/text/read.ts';
import type { Table } from '../../model/table.ts';
import type { TaskContext } from '../../model/task.ts';
import { detectDelimiter } from '../../reformat/csv.ts';
import { ReformatError } from '../../reformat/output.ts';
import { SideError } from '../tree/compare.ts';
import { diffTables, type TableDiff, type TableDiffOptions, type TableStats } from './diff.ts';
import { suggestKeyColumn, type KeyColumnSuggestion } from './keys.ts';

/** How CSV / TSV files and Excel sheets are compared as tables (with "Compare: by structure"). */
export interface TableSettings {
  header: HeaderSetting;
  options: TableDiffOptions;
  /** Excel: compare the formulas of cells that have one instead of their values */
  formulas: boolean;
}

export type TableSideInfo =
  | {
      format: 'csv';
      sizeBytes: number;
      encoding: TextEncoding;
      delimiter: string;
      rows: number;
      columns: number;
      blankLines: number;
    }
  | {
      format: 'xlsx';
      sizeBytes: number;
      /** the sheet on this side; null: the sheet is only in the other workbook */
      sheet: string | null;
      sheets: number;
      rows: number;
      columns: number;
    };

/** A sheet of a workbook comparison: matched by name (`a` and `b` differ only if the case or a lone sheet differs). */
export interface SheetInfo {
  /** B's name, else A's */
  name: string;
  a: string | null;
  b: string | null;
  changes: number;
}

export interface TableSummary {
  a: TableSideInfo;
  b: TableSideInfo;
  /** the first row holds the column names (decided by A, or B if A is empty) */
  header: boolean;
  stats: TableStats;
  changes: number;
  exact: boolean;
  options: TableDiffOptions;
  keyColumns: string[];
  unknownKeys: string[];
  duplicateKeys: { a: number; b: number };
  suggestion: KeyColumnSuggestion | null;
  /** Excel: all sheets, `sheet` is the one this summary is about; null for CSV */
  sheets: SheetInfo[] | null;
  sheet: number;
}

export interface TableComparison {
  a: Table;
  b: Table;
  diff: TableDiff;
  summary: TableSummary;
}

/** Whether both sides are CSV / TSV (detected, or `forced`); an empty side counts as the other side's format. */
export async function bothTables(
  a: Blob,
  b: Blob,
  names: { a: string; b: string },
  forced: TextFormat | 'auto',
): Promise<{ a: string; b: string } | null> {
  const headA = await readHead(a);
  const headB = headA === null ? null : await readHead(b);
  if (headA === null || headB === null) {
    return null;
  }
  const emptyA = headA.trim() === '';
  const emptyB = headB.trim() === '';
  if (forced !== 'auto') {
    if (forced !== 'csv') {
      return null;
    }
  } else {
    const formatA = emptyA ? null : detectFormat(names.a, headA);
    const formatB = emptyB ? null : detectFormat(names.b, headB);
    if ((formatA ?? formatB) !== 'csv' || (formatB ?? formatA) !== 'csv') {
      return null;
    }
  }
  const delimiterA = emptyA ? null : detectDelimiter(headA);
  const delimiterB = emptyB ? null : detectDelimiter(headB);
  const fallback = delimiterA ?? delimiterB ?? ',';
  return { a: delimiterA ?? fallback, b: delimiterB ?? fallback };
}

/**
 * How B's header row is decided: both sides are read alike, so B follows A's decision - unless A is empty and has
 * nothing to decide by.
 */
export function headerOfB(a: Table, setting: HeaderSetting): HeaderSetting {
  const decided = a.rows.length > 0 || a.header;
  return decided ? (a.header ? 'yes' : 'no') : setting;
}

/** Diffs two tables read from the files, with the summary (`sheets` null, set by the caller for workbooks). */
export async function compareTables(
  a: Table,
  b: Table,
  sides: (a: Table, b: Table) => { a: TableSideInfo; b: TableSideInfo },
  settings: TableSettings,
  ctx: TaskContext,
): Promise<TableComparison> {
  const diff = await diffTables(a, b, settings.options, ctx);
  const { stats } = diff;
  const info = sides(a, b);
  return {
    a,
    b,
    diff,
    summary: {
      a: info.a,
      b: info.b,
      header: a.rows.length > 0 || a.header ? a.header : b.header,
      stats,
      changes: stats.cellsChanged + stats.rowsAdded + stats.rowsRemoved + stats.columnsAdded + stats.columnsRemoved,
      exact: diff.exact,
      options: settings.options,
      keyColumns: diff.keyColumns,
      unknownKeys: diff.unknownKeys,
      duplicateKeys: diff.duplicateKeys,
      suggestion: suggestKeyColumn(diff, a, b, settings.options),
      sheets: null,
      sheet: 0,
    },
  };
}

/** Reads both sides as tables and diffs them; null if a side is binary. Throws a `SideError` on a syntax error. */
export async function compareTableFiles(
  a: Blob,
  b: Blob,
  delimiters: { a: string; b: string },
  settings: TableSettings,
  ctx: TaskContext,
): Promise<TableComparison | null> {
  const fail = (side: 'A' | 'B') => (error: unknown) => {
    throw error instanceof ReformatError ? new SideError(side, error) : error;
  };
  const csvA = await readCsvTable(a, delimiters.a, settings.header, ctx, 'parse A').catch(fail('A'));
  if (!csvA) {
    return null;
  }
  const csvB = await readCsvTable(b, delimiters.b, headerOfB(csvA.table, settings.header), ctx, 'parse B').catch(
    fail('B'),
  );
  if (!csvB) {
    return null;
  }
  return compareTables(
    csvA.table,
    csvB.table,
    () => {
      const side = (csv: CsvTable): TableSideInfo => ({
        format: 'csv',
        sizeBytes: csv.sizeBytes,
        encoding: csv.encoding,
        delimiter: csv.delimiter,
        rows: csv.table.rows.length,
        columns: csv.table.columns.length,
        blankLines: csv.blankLines,
      });
      return { a: side(csvA), b: side(csvB) };
    },
    settings,
    ctx,
  );
}
