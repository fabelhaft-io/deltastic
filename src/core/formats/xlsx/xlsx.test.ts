import { describe, expect, it } from 'vitest';
import { CancelledError, immediateContext } from '../../model/task.ts';
import {
  isDateFormat,
  isTimeFormat,
  readWorkbook,
  readWorkbookSide,
  serialToIso,
  sheetTable,
  shiftFormula,
  workbookKind,
  WorkbookError,
} from './workbook.ts';
import { writeWorkbook, writeZip } from './write.ts';
import { readZipDirectory, readZipText, UnpackLimitError, ZipError } from './zip.ts';

const budget = () => ({ remaining: 64 * 1024 * 1024 });
const read = (blob: Blob, formulas = false) =>
  readWorkbook(blob, { formulas }, budget(), immediateContext(), 'parse A');

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
/** A workbook from raw parts: one sheet `S` with `sheetData`, shared strings, and styles (0 general, 1 date, 2 time). */
function rawBook(sheetData: string, sst = ''): Promise<Blob> {
  return writeZip([
    {
      name: '_rels/.rels',
      text: `<Relationships><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      text: `<workbook xmlns:r="${REL}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      text:
        `<Relationships><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>` +
        `<Relationship Id="rId2" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/>` +
        `<Relationship Id="rId3" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: 'xl/worksheets/sheet1.xml', text: `<worksheet><sheetData>${sheetData}</sheetData></worksheet>` },
    { name: 'xl/sharedStrings.xml', text: `<sst>${sst}</sst>` },
    {
      name: 'xl/styles.xml',
      text: '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="20"/></cellXfs></styleSheet>',
    },
  ]);
}

const rowsOf = async (blob: Blob, formulas = false) => (await read(blob, formulas)).sheets[0]?.rows;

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
    expect(isTimeFormat('h:mm AM/PM')).toBe(true);
    expect(isTimeFormat('[h]:mm:ss')).toBe(true);
    expect(isTimeFormat('dd.mm.yyyy hh:mm')).toBe(false);
    expect(isTimeFormat('0.00')).toBe(false);
    expect(serialToIso(0.75, false)).toBe('18:00:00');
    expect(serialToIso(0, true)).toBe('1904-01-01');
    expect(serialToIso(45382.5, false)).toBe('2024-03-31T12:00:00');
  });

  it('counts the 1900 serials before March 1900 like Excel, with its invented leap day', () => {
    expect(serialToIso(1, false)).toBe('1900-01-01');
    expect(serialToIso(59, false)).toBe('1900-02-28');
    expect(serialToIso(60, false)).toBe('1900-02-29');
    expect(serialToIso(60.5, false)).toBe('1900-02-29T12:00:00');
    expect(serialToIso(61, false)).toBe('1900-03-01');
    expect(serialToIso(1, true)).toBe('1904-01-02');
  });

  it('shows midnight in a time format as a time, also a time that rounds up to midnight', () => {
    expect(serialToIso(0, false, true)).toBe('00:00:00');
    expect(serialToIso(0, true, true)).toBe('00:00:00');
    expect(serialToIso(0.9999999, false, true)).toBe('24:00:00');
    expect(serialToIso(0.9999999, false)).toBe('24:00:00');
    // 0 in a date format: the day before 1900-01-01 (Excel shows 1900-01-00)
    expect(serialToIso(0, false)).toBe('1899-12-31');
  });

  it('keeps numbers Excel cannot show as a date', () => {
    expect(serialToIso(2_958_465, false)).toBe('9999-12-31');
    expect(serialToIso(2_958_465.99999999, false)).toBeNull();
    expect(serialToIso(2_958_466, false)).toBeNull();
    expect(serialToIso(3e6, false)).toBeNull();
    expect(serialToIso(2_957_003, true)).toBe('9999-12-31');
    expect(serialToIso(2_957_004, true)).toBeNull();
    expect(serialToIso(-1, false)).toBeNull();
    expect(serialToIso(Number.NaN, false)).toBeNull();
  });

  it('reads date and time cells, keeping a number too large for a date', async () => {
    const blob = await rawBook(
      '<row r="1"><c r="A1" s="2"><v>0</v></c><c r="B1" s="2"><v>0.5</v></c><c r="C1" s="1"><v>1</v></c>' +
        '<c r="D1" s="1"><v>123456789012</v></c><c r="E1" s="1"><v>-5</v></c></row>',
    );
    expect(await rowsOf(blob)).toEqual([['00:00:00', '12:00:00', '1900-01-01', '123456789012', '-5']]);
  });

  it('leaves out phonetic runs of inline strings and decodes _xHHHH_ escapes', async () => {
    const blob = await rawBook(
      '<row r="1"><c r="A1" t="inlineStr"><is><t>漢字</t><rPh sb="0" eb="2"><t>カンジ</t></rPh></is></c>' +
        '<c r="B1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>x_x0009_y</t></is></c></row>',
      '<si><t>a_x000D_b _x005F_x000D_ c_x005f_</t></si>',
    );
    expect(await rowsOf(blob)).toEqual([['漢字', 'a\rb _x000D_ c_', 'x\ty']]);
  });

  it('shifts whole-column and whole-row references of shared formulas, keeping $ ones', () => {
    expect(shiftFormula('SUM(A:A)+SUM($B:C)', 5, 1)).toBe('SUM(B:B)+SUM($B:D)');
    expect(shiftFormula('SUM(2:2)*SUM($3:4)', 1, 3)).toBe('SUM(3:3)*SUM($3:5)');
    expect(shiftFormula("SUM(Sheet2!A:B)+'My Sheet'!C:C", 0, 1)).toBe("SUM(Sheet2!B:C)+'My Sheet'!D:D");
    expect(shiftFormula('A1:B2+"A:A"', 1, 1)).toBe('B2:C3+"A:A"');
  });

  it('counts the empty cells before a value far right against the unpack budget', async () => {
    let sheet = '';
    for (let r = 1; r <= 100; r++) {
      sheet += `<row r="${r}"><c r="XFD${r}"><v>1</v></c></row>`;
    }
    const blob = await rawBook(sheet);
    await expect(
      readWorkbook(blob, { formulas: false }, { remaining: 1024 * 1024 }, immediateContext(), 'p'),
    ).rejects.toThrow(UnpackLimitError);
    const one = await rawBook('<row r="1"><c r="XFD1"><v>1</v></c></row>');
    const used = { remaining: 1024 * 1024 };
    expect((await readWorkbook(one, { formulas: false }, used, immediateContext(), 'p')).sheets[0]?.width).toBe(16384);
    expect(1024 * 1024 - used.remaining).toBeGreaterThan(16383 * 8);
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

  it('turns broken archives into ZipErrors, and a broken side into a WorkbookError', async () => {
    const good = new Uint8Array(await (await writeWorkbook([{ name: 'S', rows: [['a', 1]] }])).arrayBuffer());
    const side = (bytes: Uint8Array<ArrayBuffer>) =>
      readWorkbookSide(new Blob([bytes]), 'A', { formulas: false }, budget(), immediateContext());

    // corrupt deflate data in the workbook part
    const entry = (await readZipDirectory(new Blob([good]))).get('xl/workbook.xml');
    expect(entry?.method).toBe(8);
    const corrupt = good.slice();
    const data = (entry?.offset ?? 0) + 30 + 'xl/workbook.xml'.length;
    corrupt.fill(0xff, data, data + 20);
    await expect(side(corrupt)).rejects.toThrow(WorkbookError);
    await expect(
      readZipText(new Blob([corrupt]), entry as never, budget(), immediateContext(), () => {}),
    ).rejects.toThrow(/xl\/workbook.xml can't be unpacked/);

    // the last central directory entry's extra field runs past the directory
    const view = new DataView(good.buffer.slice(0));
    const eocd = good.length - 22;
    const start = view.getUint32(eocd + 16, true);
    const end = start + view.getUint32(eocd + 12, true);
    let last = start;
    for (let p = start; p < end; p += 46 + view.getUint16(p + 28, true) + view.getUint16(p + 30, true)) {
      last = p;
    }
    view.setUint16(last + 30, 400, true);
    const overrun = new Uint8Array(view.buffer);
    await expect(readZipDirectory(new Blob([overrun]))).rejects.toThrow(ZipError);
    await expect(side(overrun)).rejects.toThrow(WorkbookError);
    expect(await workbookKind(new Blob([overrun]), 'data.zip')).toBe('other');

    // a ZIP64 locator pointing past the end of the file
    const zip64 = new DataView(new ArrayBuffer(42));
    zip64.setUint32(0, 0x07064b50, true);
    zip64.setBigUint64(8, 10n ** 12n, true);
    zip64.setUint32(20, 0x06054b50, true);
    zip64.setUint16(30, 0xffff, true);
    await expect(readZipDirectory(new Blob([zip64.buffer]))).rejects.toThrow(ZipError);
  });

  it('survives random damage: every broken workbook is a WorkbookError', async () => {
    const good = new Uint8Array(
      await (
        await writeWorkbook([{ name: 'S', rows: Array.from({ length: 30 }, (_, i) => [`row ${i}`, i, { date: i }]) }])
      ).arrayBuffer(),
    );
    let seed = 7;
    const random = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 2 ** 32;
    };
    for (let round = 0; round < 150; round++) {
      const bytes = good.slice();
      for (let n = 1 + Math.floor(random() * 4); n > 0; n--) {
        bytes[Math.floor(random() * bytes.length)] = Math.floor(random() * 256);
      }
      try {
        await readWorkbookSide(new Blob([bytes]), 'A', { formulas: false }, budget(), immediateContext());
      } catch (error) {
        expect(error, `round ${round}`).toBeInstanceOf(WorkbookError);
      }
    }
  });

  it('lets cancellation through unchanged', async () => {
    const blob = await writeWorkbook([{ name: 'S', rows: [['a']] }]);
    const controller = new AbortController();
    controller.abort();
    await expect(
      readWorkbookSide(blob, 'A', { formulas: false }, budget(), immediateContext(controller.signal)),
    ).rejects.toThrow(CancelledError);
  });
});
