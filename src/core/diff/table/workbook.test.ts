import { describe, expect, it } from 'vitest';
import { workbookText } from '../../formats/xlsx/text.ts';
import { bothWorkbooks, readWorkbookSide, WorkbookError, workbookKind } from '../../formats/xlsx/workbook.ts';
import { writeWorkbook, writeZip } from '../../formats/xlsx/write.ts';
import { immediateContext } from '../../model/task.ts';
import { DEFAULT_TABLE_DIFF_OPTIONS } from './diff.ts';
import { compareWorkbookFiles, matchSheets } from './workbook.ts';

const settings = (keyColumns: string[] = [], formulas = false) => ({
  header: 'auto' as const,
  options: { ...DEFAULT_TABLE_DIFF_OPTIONS, keyColumns },
  formulas,
});
const budget = () => ({ remaining: 64 * 1024 * 1024 });

describe('workbook comparison', () => {
  it('matches sheets by name, then ignoring case; the only sheets of two workbooks whatever their names', () => {
    expect(matchSheets(['Prices', 'Stock'], ['stock', 'Prices'])).toEqual([
      { a: 1, b: 0 },
      { a: 0, b: 1 },
    ]);
    expect(matchSheets(['Sheet1'], ['Tabelle1'])).toEqual([{ a: 0, b: 0 }]);
    // only in A: after its predecessor in A; only in B: where B has it
    expect(matchSheets(['One', 'Old', 'Two', 'Gone'], ['One', 'Two', 'New', 'Newer'])).toEqual([
      { a: 0, b: 0 },
      { a: 1, b: null },
      { a: 2, b: 1 },
      { a: 3, b: null },
      { a: null, b: 2 },
      { a: null, b: 3 },
    ]);
    expect(matchSheets(['Notes', 'Prices'], ['Prices', 'Added'])).toEqual([
      { a: 0, b: null },
      { a: 1, b: 0 },
      { a: null, b: 1 },
    ]);
    expect(matchSheets(['X', 'Y'], [])).toEqual([
      { a: 0, b: null },
      { a: 1, b: null },
    ]);
  });

  it('compares the sheets as tables, rows by key, and reports sheets only in one workbook', async () => {
    const a = await writeWorkbook([
      {
        name: 'Prices',
        rows: [
          ['sku', 'price', 'since'],
          ['A-1', 9.5, { date: 45382 }],
          ['B-2', 3, { date: 45383 }],
          ['C-3', 1, null],
        ],
      },
      { name: 'Notes', rows: [['text'], ['hello']] },
    ]);
    const b = await writeWorkbook([
      {
        name: 'Prices',
        rows: [
          ['sku', 'price', 'since'],
          ['C-3', 1, null],
          ['B-2', 3.5, { date: 45383 }],
          ['A-1', 9.5, { date: 45382 }],
        ],
      },
      { name: 'Added', rows: [['id'], [1], [2]] },
    ]);
    const { sheets } = await compareWorkbookFiles(a, b, settings(['sku']), budget(), immediateContext());
    const summaries = sheets.map((sheet) => sheet.summary);
    expect(summaries[0]?.sheets).toEqual([
      { name: 'Prices', a: 'Prices', b: 'Prices', changes: 1 },
      // only in A: after its predecessor in A
      { name: 'Notes', a: 'Notes', b: null, changes: 1 },
      { name: 'Added', a: null, b: 'Added', changes: 2 },
    ]);
    expect(summaries.map((summary) => summary.sheet)).toEqual([0, 1, 2]);
    // the done criterion for Excel: re-sorted rows and one changed cell report exactly that cell
    expect(summaries[0]?.stats).toMatchObject({ cellsChanged: 1, rowsAdded: 0, rowsRemoved: 0 });
    expect(summaries[0]?.a).toEqual({
      format: 'xlsx',
      sizeBytes: a.size,
      sheet: 'Prices',
      sheets: 2,
      rows: 3,
      columns: 3,
    });
    expect(summaries[1]?.stats).toMatchObject({ rowsRemoved: 1 });
    expect(summaries[2]?.stats).toMatchObject({ rowsAdded: 2, columnsAdded: 0 });
    expect(summaries[2]?.a).toMatchObject({ sheet: null, sheets: 2, rows: 0, columns: 0 });
    expect(sheets[0]?.a.unit).toBe('row');
    // Excel's row numbers (the header is row 1)
    expect([...(sheets[0]?.b.lines ?? [])]).toEqual([2, 3, 4]);
  });

  it('compares formulas instead of values if asked', async () => {
    const a = await writeWorkbook([
      {
        name: 'S',
        rows: [
          ['x', 'y'],
          [2, { formula: 'A2*2', value: 4 }],
        ],
      },
    ]);
    const b = await writeWorkbook([
      {
        name: 'S',
        rows: [
          ['x', 'y'],
          [2, { formula: 'A2+2', value: 4 }],
        ],
      },
    ]);
    const values = await compareWorkbookFiles(a, b, settings(), budget(), immediateContext());
    expect(values.sheets[0]?.summary.changes).toBe(0);
    const formulas = await compareWorkbookFiles(a, b, settings([], true), budget(), immediateContext());
    expect(formulas.sheets[0]?.summary.stats.cellsChanged).toBe(1);
  });

  it('renders a workbook as text: a line per sheet name, rows as tab-separated values', async () => {
    const blob = await writeWorkbook([
      {
        name: 'One',
        rows: [
          ['a', 'b\tc'],
          [1, 'line\nbreak'],
        ],
      },
      { name: 'Two', rows: [['back\\slash']] },
    ]);
    const workbook = await readWorkbookSide(blob, 'A', { formulas: false }, budget(), immediateContext());
    expect(workbookText(workbook).lines).toEqual([
      '=== One ===',
      'a\tb\\tc',
      '1\tline\\nbreak',
      '',
      '=== Two ===',
      'back\\\\slash',
    ]);
  });

  it('detects workbooks by name or content, and reports what is not one', async () => {
    const workbook = await writeWorkbook([{ name: 'S', rows: [['a']] }]);
    const zip = await writeZip([{ name: 'readme.txt', text: 'hi' }]);
    const empty = new Blob([]);
    expect(await workbookKind(workbook, 'data.bin')).toBe('workbook');
    expect(await workbookKind(zip, 'archive.zip')).toBe('other');
    expect(await workbookKind(new Blob(['a,b\n']), 'a.csv')).toBe('other');
    expect(await workbookKind(new Blob(['not a zip']), 'broken.xlsx')).toBe('workbook');
    expect(await bothWorkbooks(workbook, empty, { a: 'a.xlsx', b: 'b.xlsx' })).toBe(true);
    expect(await bothWorkbooks(empty, empty, { a: 'a.xlsx', b: 'b.xlsx' })).toBe(false);
    expect(await bothWorkbooks(workbook, zip, { a: 'a.xlsx', b: 'b.zip' })).toBe(false);

    const read = (blob: Blob) => readWorkbookSide(blob, 'B', { formulas: false }, budget(), immediateContext());
    expect((await read(empty)).sheets).toEqual([]);
    await expect(read(new Blob(['not a zip']))).rejects.toThrow(WorkbookError);
    await expect(read(zip)).rejects.toThrow(/^B is not a readable Excel workbook \(not an Excel workbook/);
    const brokenXml = await writeZip([
      { name: 'xl/workbook.xml', text: '<workbook><sheets><sheet name="S" r:id="rId1"/></workbook>' },
    ]);
    await expect(read(brokenXml)).rejects.toThrow(WorkbookError);
    const tooLarge = readWorkbookSide(workbook, 'B', { formulas: false }, { remaining: 100 }, immediateContext());
    await expect(tooLarge).rejects.toMatchObject({
      tooLarge: true,
      message:
        'The workbooks are too large to compare in the browser: together with A, B it unpacks to more data than the browser can compare',
    });
  });
});
