import { readWorkbookSide, sheetTable, type RawSheet, type Workbook } from '../../formats/xlsx/workbook.ts';
import type { UnpackBudget } from '../../formats/xlsx/zip.ts';
import type { Table } from '../../model/table.ts';
import type { TaskContext } from '../../model/task.ts';
import {
  compareTables,
  headerOfB,
  type SheetInfo,
  type TableComparison,
  type TableSettings,
  type TableSideInfo,
} from './compare.ts';

/**
 * Excel workbooks compared sheet by sheet (CLAUDE.md, "Table diff"): sheets are matched by name, each pair is
 * compared as tables; a sheet only in one workbook is compared with an empty one (all rows added / removed).
 */

export interface WorkbookComparison {
  /** one per matched sheet, in the order of `summary.sheets` */
  sheets: TableComparison[];
}

/**
 * Pairs the sheets by name: exactly, then ignoring case; two workbooks with one sheet each are paired whatever the
 * names (`Sheet1` / `Tabelle1`, an export named by date) - with more sheets a different name means another sheet.
 * In B's order, a sheet only in A after its predecessor in A.
 */
export function matchSheets(a: readonly string[], b: readonly string[]): Array<{ a: number | null; b: number | null }> {
  const partnerOfB = new Array<number | null>(b.length).fill(null);
  const matchedA = new Set<number>();
  const pair = (same: (x: string, y: string) => boolean) => {
    b.forEach((nameB, j) => {
      if (partnerOfB[j] !== null) {
        return;
      }
      const i = a.findIndex((nameA, index) => !matchedA.has(index) && same(nameA, nameB));
      if (i >= 0) {
        partnerOfB[j] = i;
        matchedA.add(i);
      }
    });
  };
  pair((x, y) => x === y);
  pair((x, y) => x.toLowerCase() === y.toLowerCase());
  if (a.length === 1 && b.length === 1) {
    partnerOfB[0] = 0;
    matchedA.add(0);
  }

  const merged: Array<{ a: number | null; b: number | null }> = b.map((_, j) => ({ a: partnerOfB[j] ?? null, b: j }));
  // sheets only in A: after the merged position of the sheet before them in A
  for (let i = 0; i < a.length; i++) {
    if (matchedA.has(i)) {
      continue;
    }
    const at = i === 0 ? -1 : merged.findIndex((entry) => entry.a === i - 1);
    merged.splice(at + 1, 0, { a: i, b: null });
  }
  return merged;
}

/** A table without rows, shaped like `like`: the missing side of a sheet that's only in one workbook. */
function emptyLike(like: Table): Table {
  return { columns: like.columns, header: like.header, rows: [], lines: new Int32Array(0), unit: 'row' };
}

/** Reads both workbooks and compares their sheets. Throws a `WorkbookError` if a side can't be read. */
export async function compareWorkbookFiles(
  a: Blob,
  b: Blob,
  settings: TableSettings,
  budget: UnpackBudget,
  ctx: TaskContext,
): Promise<WorkbookComparison> {
  const workbookA = await readWorkbookSide(a, 'A', { formulas: settings.formulas }, budget, ctx);
  const workbookB = await readWorkbookSide(b, 'B', { formulas: settings.formulas }, budget, ctx);
  const pairs = matchSheets(
    workbookA.sheets.map((sheet) => sheet.name),
    workbookB.sheets.map((sheet) => sheet.name),
  );
  const sheets: TableComparison[] = [];
  const infos: SheetInfo[] = [];
  for (const pair of pairs) {
    const rawA = pair.a === null ? null : (workbookA.sheets[pair.a] ?? null);
    const rawB = pair.b === null ? null : (workbookB.sheets[pair.b] ?? null);
    let tableA: Table;
    let tableB: Table;
    if (rawA && rawB) {
      tableA = sheetTable(rawA, settings.header);
      tableB = sheetTable(rawB, headerOfB(tableA, settings.header));
    } else if (rawA) {
      tableA = sheetTable(rawA, settings.header);
      tableB = emptyLike(tableA);
    } else if (rawB) {
      tableB = sheetTable(rawB, settings.header);
      tableA = emptyLike(tableB);
    } else {
      continue;
    }
    const side = (workbook: Workbook, raw: RawSheet | null, table: Table): TableSideInfo => ({
      format: 'xlsx',
      sizeBytes: workbook.sizeBytes,
      sheet: raw?.name ?? null,
      sheets: workbook.sheets.length,
      rows: table.rows.length,
      columns: raw ? table.columns.length : 0,
    });
    const comparison = await compareTables(
      tableA,
      tableB,
      (x, y) => ({ a: side(workbookA, rawA, x), b: side(workbookB, rawB, y) }),
      settings,
      ctx,
    );
    comparison.summary.sheet = sheets.length;
    sheets.push(comparison);
    infos.push({
      name: rawB?.name ?? rawA?.name ?? '',
      a: rawA?.name ?? null,
      b: rawB?.name ?? null,
      changes: comparison.summary.changes,
    });
  }
  for (const sheet of sheets) {
    sheet.summary.sheets = infos;
  }
  return { sheets };
}
