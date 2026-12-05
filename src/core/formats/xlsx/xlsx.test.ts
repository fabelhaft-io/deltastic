import { describe, expect, it } from 'vitest';
import { immediateContext } from '../../model/task.ts';
import { isDateFormat, readWorkbook, serialToIso, sheetTable, shiftFormula } from './workbook.ts';
import { writeWorkbook, writeZip } from './write.ts';
import { readZipDirectory, UnpackLimitError, ZipError } from './zip.ts';

const budget = () => ({ remaining: 64 * 1024 * 1024 });
const read = (blob: Blob, formulas = false) =>
  readWorkbook(blob, { formulas }, budget(), immediateContext(), 'parse A');

describe('xlsx', () => {
  it('reads sheets with strings, numbers, booleans, dates, inline strings, errors and formulas', async () => {
    const blob = await writeWorkbook([
      {
        name: 'Prices',
        rows: [
          ['sku', 'price', 'in stock', 'since', 'note', 'total'],
          ['A-1', 9.5, true, { date: 45382 }, { inline: 'x & y' }, { formula: 'B2*2', value: 19 }],
          [],
          ['B-2', 0.1, false, { date: 45382.5 }, null, { formula: 'B4*2', value: 0.2 }],
        ],
      },
      { name: 'Empty', rows: [] },
    ]);
    const workbook = await read(blob);
    expect(workbook.sheets.map((sheet) => sheet.name)).toEqual(['Prices', 'Empty']);
    const [prices] = workbook.sheets;
    expect(prices?.rows).toEqual([
      ['sku', 'price', 'in stock', 'since', 'note', 'total'],
      ['A-1', '9.5', 'TRUE', '2024-03-31', 'x & y', '19'],
      ['B-2', '0.1', 'FALSE', '2024-03-31T12:00:00', '', '0.2'],
    ]);
    // the empty row 3 is left out, row numbers stay Excel's
    expect(prices?.lines).toEqual([1, 2, 4]);
    const table = sheetTable(prices as never, 'auto');
    expect(table).toMatchObject({
      header: true,
      unit: 'row',
      columns: ['sku', 'price', 'in stock', 'since', 'note', 'total'],
    });
    expect([...table.lines]).toEqual([2, 4]);

    const formulas = await read(blob, true);
    expect(formulas.sheets[0]?.rows[1]?.[5]).toBe('=B2*2');
  });

  it('resolves shared formulas by shifting their relative references', async () => {
    expect(shiftFormula('SUM(A1:$B$2)*C$3+"A1"&Sheet2!D4', 2, 1)).toBe('SUM(B3:$B$2)*D$3+"A1"&Sheet2!E6');
    expect(shiftFormula('LOG10(A1)', 1, 0)).toBe('LOG10(A2)');
    const blob = await writeWorkbook([
      {
        name: 'S',
        rows: [
          [1, { formula: 'A1*2', value: 2, shared: { si: 0, ref: 'B1:B2' } }],
          [2, { formula: '', value: 4, shared: { si: 0 } }],
        ],
      },
    ]);
    expect((await read(blob, true)).sheets[0]?.rows).toEqual([
      ['1', '=A1*2'],
      ['2', '=A2*2'],
    ]);
  });

  it('knows date formats and converts serials', () => {
    expect(isDateFormat('yyyy-mm-dd')).toBe(true);
    expect(isDateFormat('[$-407]dd.mm.yyyy hh:mm')).toBe(true);
    expect(isDateFormat('#,##0.00 "days"')).toBe(false);
    expect(isDateFormat('[Red]0.00')).toBe(false);
    expect(isDateFormat('General')).toBe(false);
    expect(serialToIso(1, false)).toBe('1899-12-31');
    expect(serialToIso(0.75, false)).toBe('18:00:00');
    expect(serialToIso(0, true)).toBe('1904-01-01');
  });

  it('reads stored entries too, and refuses what is not a workbook or unpacks too far', async () => {
    const stored = await writeWorkbook([{ name: 'S', rows: [['a']] }], { store: true });
    expect((await read(stored)).sheets[0]?.rows).toEqual([['a']]);
    const plain = await writeZip([{ name: 'readme.txt', text: 'hi' }]);
    await expect(read(plain)).rejects.toThrow(ZipError);
    await expect(readZipDirectory(new Blob(['not a zip at all, just text']))).rejects.toThrow(/not a zip/);
    const big = await writeWorkbook([{ name: 'S', rows: Array.from({ length: 2000 }, (_, i) => [`row ${i}`, i]) }]);
    await expect(
      readWorkbook(big, { formulas: false }, { remaining: 10_000 }, immediateContext(), 'p'),
    ).rejects.toThrow(UnpackLimitError);
  });
});
