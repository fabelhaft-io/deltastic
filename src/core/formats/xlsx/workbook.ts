import { columnNames, type Table } from '../../model/table.ts';
import type { TaskContext } from '../../model/task.ts';
import { createXmlTokenReader, decodeReferences, type StartTag, type XmlHandler } from '../../reformat/xml.ts';
import { looksLikeHeaderRow, type HeaderSetting } from '../csv/table.ts';
import type { SinkResult } from '../text/lines.ts';
import { ReformatError } from '../../reformat/output.ts';
import {
  looksLikeZip,
  readZipDirectory,
  readZipText,
  UnpackLimitError,
  ZipError,
  type UnpackBudget,
  type ZipEntry,
} from './zip.ts';

/**
 * Excel workbooks (`.xlsx`, CLAUDE.md "Format rules"): every sheet as a table of strings - the values as Excel
 * stores them (numbers as written, shared and inline strings, `TRUE` / `FALSE`, errors like `#N/A`), dates and times
 * (cells with a date format) as ISO strings, or with `formulas` the formula (`=SUM(B2:B9)`) of cells that have one.
 * Formatting is ignored. Read with the own zip reader and the XML tokenizer, sheet by sheet, streaming.
 */

/** A sheet as read: its non-empty rows with their row numbers, before the header row is decided. */
export interface RawSheet {
  name: string;
  rows: string[][];
  /** Excel row number per row */
  lines: number[];
  width: number;
}

export interface Workbook {
  sheets: RawSheet[];
  sizeBytes: number;
}

export interface WorkbookSettings {
  /** compare formulas instead of their values */
  formulas: boolean;
}

/** A sheet as a table: the first row as column names if `header` says so (`auto`: if it looks like names). */
export function sheetTable(sheet: RawSheet, header: HeaderSetting): Table {
  const first = sheet.rows[0];
  const hasHeader = first !== undefined && (header === 'yes' || (header === 'auto' && looksLikeHeaderRow(first)));
  const rows = hasHeader ? sheet.rows.slice(1) : sheet.rows;
  const lines = hasHeader ? sheet.lines.slice(1) : sheet.lines;
  return {
    columns: columnNames(hasHeader ? (first ?? null) : null, sheet.width),
    header: hasHeader,
    rows,
    lines: Int32Array.from(lines),
    unit: 'row',
  };
}

// --- a small SAX layer over the XML tokenizer -----------------------------------------------------------------

type Attributes = Record<string, string>;

interface SaxCallbacks {
  start?(name: string, attributes: Attributes, selfClosing: boolean): void;
  end?(name: string): void;
  text?(text: string): void;
}

/** Local names (prefixes dropped), decoded attribute values and text; end tags are checked by name. */
class Sax implements XmlHandler {
  private readonly stack: Array<{ name: string; line: number }> = [];
  private readonly callbacks: SaxCallbacks;

  constructor(callbacks: SaxCallbacks) {
    this.callbacks = callbacks;
  }

  start(tag: StartTag, line: number): void {
    const attributes: Attributes = {};
    for (const attribute of tag.attributes) {
      attributes[attribute.name] = decodeReferences(attribute.value);
    }
    const name = localName(tag.name);
    this.callbacks.start?.(name, attributes, tag.selfClosing);
    if (tag.selfClosing) {
      this.callbacks.end?.(name);
    } else {
      this.stack.push({ name: tag.name, line });
    }
  }

  end(name: string): string | null {
    const top = this.stack.pop();
    if (!top || top.name !== name) {
      return `end tag </${name}> does not match`;
    }
    this.callbacks.end?.(localName(name));
    return null;
  }

  text(source: string, cdata: boolean): void {
    this.callbacks.text?.(cdata ? source.slice(9, -3) : decodeReferences(source));
  }

  other(): void {}

  openElement(): { name: string; line: number } | undefined {
    return this.stack[this.stack.length - 1];
  }

  result(): SinkResult {
    return { lines: [], eols: new Uint8Array(0) };
  }
}

const localName = (name: string) => name.slice(name.indexOf(':') + 1);

/** An attribute by local name (`r:id` -> `id`), ignoring the prefix. */
function attributeByLocalName(attributes: Attributes, name: string): string | undefined {
  for (const [key, value] of Object.entries(attributes)) {
    if (key === name || (key.endsWith(`:${name}`) && key.includes(':'))) {
      return value;
    }
  }
  return undefined;
}

async function parsePart(
  blob: Blob,
  entry: ZipEntry,
  budget: UnpackBudget,
  ctx: TaskContext,
  callbacks: SaxCallbacks,
): Promise<void> {
  const reader = createXmlTokenReader(new Sax(callbacks));
  await readZipText(blob, entry, budget, ctx, (text) => reader.push(text));
  reader.end();
}

// --- paths and relationships ------------------------------------------------------------------------------------

/** Resolves a relationship target against the folder of the part that refers to it. */
function resolvePath(base: string, target: string): string {
  const segments = target.startsWith('/') ? [] : base.split('/').slice(0, -1);
  for (const segment of target.replace(/^\//, '').split('/')) {
    if (segment === '..') {
      segments.pop();
    } else if (segment !== '.' && segment !== '') {
      segments.push(segment);
    }
  }
  return segments.join('/');
}

/** The relationships of a part: id -> resolved target. */
async function relationships(
  blob: Blob,
  entries: Map<string, ZipEntry>,
  part: string,
  budget: UnpackBudget,
  ctx: TaskContext,
): Promise<Map<string, { target: string; type: string }>> {
  const slash = part.lastIndexOf('/');
  const relsPath = `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`;
  const entry = entries.get(relsPath);
  const map = new Map<string, { target: string; type: string }>();
  if (!entry) {
    return map;
  }
  await parsePart(blob, entry, budget, ctx, {
    start(name, attributes) {
      if (name === 'Relationship' && attributes.Id && attributes.Target && attributes.TargetMode !== 'External') {
        map.set(attributes.Id, { target: resolvePath(part, attributes.Target), type: attributes.Type ?? '' });
      }
    },
  });
  return map;
}

// --- dates ------------------------------------------------------------------------------------------------------

/** Built-in number formats that show dates / times, and those of them that show only a time. */
const BUILTIN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
const BUILTIN_TIMES = new Set([18, 19, 20, 21, 45, 46, 47]);

/** A number format's code without quoted text, escapes and `[colours]` (elapsed `[h]` / `[mm]` / `[ss]` -> `h`). */
const formatLetters = (code: string) =>
  code
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/\[(?:h+|m+|s+)\]/gi, 'h')
    .replace(/\[[^\]]*\]/g, '');

/** Whether a number format code shows a date or time (d, m, y, h, s outside quotes, escapes and [colours]). */
export function isDateFormat(code: string): boolean {
  const plain = formatLetters(code);
  return /[dmyhs]/i.test(plain) && !/^general$/i.test(plain.trim());
}

/** Whether a date format code shows only a time of day (`h:mm`, `[h]:mm:ss`, `mm:ss`): no day or year. */
export function isTimeFormat(code: string): boolean {
  const plain = formatLetters(code);
  return isDateFormat(code) && /[hs]/i.test(plain) && !/[dy]/i.test(plain);
}

/** How a cell style shows numbers: as a date (or date and time), as a time of day, or as a number (`null`). */
export type DateStyle = 'date' | 'time' | null;

const DAY_SECONDS = 86_400;
const DAY_MS = DAY_SECONDS * 1000;
/** Day 0 of the 1900 system for serials from 61 (1900-03-01) on: Excel counts the non-existent 1900-02-29 (60). */
const EPOCH_1900 = Date.UTC(1899, 11, 30);
/** Day 0 for serials below 60, before Excel's fictitious leap day: 1 is 1900-01-01. */
const EPOCH_1900_EARLY = Date.UTC(1899, 11, 31);
const EPOCH_1904 = Date.UTC(1904, 0, 1);
/** 9999-12-31, the last day Excel shows, in the 1900 system (the 1904 system counts 1,462 days less). */
const MAX_SERIAL_1900 = 2_958_465;

const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * An Excel serial date as ISO: `2024-03-31`, `2024-03-31T08:30:00`, or a time of day `08:30:00` (a serial below 1,
 * also 0 in a `time` format; a time that rounds up to midnight is `24:00:00`). Serial 60 of the 1900 system is the
 * day Excel invented, shown as Excel shows it: `1900-02-29`. Null for what Excel can't show as a date - negative,
 * not finite, or after 9999-12-31 - so the caller keeps the number.
 */
export function serialToIso(serial: number, date1904: boolean, timeOnly = false): string | null {
  const maxDay = date1904 ? MAX_SERIAL_1900 - 1462 : MAX_SERIAL_1900;
  if (!Number.isFinite(serial) || serial < 0 || serial >= maxDay + 1) {
    return null;
  }
  const seconds = Math.round(serial * DAY_SECONDS);
  const ofDay = (s: number) => `${pad2(Math.floor(s / 3600))}:${pad2(Math.floor(s / 60) % 60)}:${pad2(s % 60)}`;
  if (serial < 1 && (serial > 0 || timeOnly)) {
    return ofDay(seconds);
  }
  const days = Math.floor(seconds / DAY_SECONDS);
  const rest = seconds - days * DAY_SECONDS;
  if (days > maxDay) {
    return null;
  }
  let day: string;
  if (date1904) {
    day = new Date(EPOCH_1904 + days * DAY_MS).toISOString().slice(0, 10);
  } else if (days === 60) {
    day = '1900-02-29';
  } else {
    day = new Date((days < 60 ? EPOCH_1900_EARLY : EPOCH_1900) + days * DAY_MS).toISOString().slice(0, 10);
  }
  return rest === 0 ? day : `${day}T${ofDay(rest)}`;
}

// --- strings ----------------------------------------------------------------------------------------------------

/**
 * Decodes Excel's escapes of characters XML can't hold (`_x000D_` is a CR, `_x0009_` a tab); `_x005F_` is a literal
 * `_`, so `_x005F_x000D_` stays the text `_x000D_`.
 */
export function decodeEscapes(text: string): string {
  return text.includes('_x')
    ? text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    : text;
}

/**
 * What an empty cell before a value costs (a slot in the row's array), counted against the unpack budget: a value
 * far right (`XFD1`) pads its row with 16,383 empty cells that the file doesn't hold.
 */
const PADDING_BYTES = 8;

// --- formulas ---------------------------------------------------------------------------------------------------

// a cell reference (`D4`), a whole-column (`A:C`) or a whole-row range (`2:5`), also into another sheet
// (`Sheet2!D4` shifts as well); not inside names, numbers or quoted names
const REFERENCE =
  /(^|[^A-Za-z0-9_.$'"])(?:(\$?)([A-Z]{1,3})(\$?)(\d+)|(\$?)([A-Z]{1,3}):(\$?)([A-Z]{1,3})|(\$?)(\d+):(\$?)(\d+))(?![A-Za-z0-9_(])/g;

function columnIndex(letters: string): number {
  let index = 0;
  for (const letter of letters) {
    index = index * 26 + (letter.charCodeAt(0) - 64);
  }
  return index - 1;
}

function columnLetters(index: number): string {
  let letters = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  }
  return letters;
}

/**
 * A shared formula moved by `rows` / `columns`: relative references shift, `$` ones stay - cells, whole columns
 * (`A:A`) and whole rows (`2:2`); strings untouched.
 */
export function shiftFormula(formula: string, rows: number, columns: number): string {
  const column = (absolute: string, letters: string) =>
    `${absolute}${absolute ? letters : columnLetters(columnIndex(letters) + columns)}`;
  const row = (absolute: string, digits: string) => `${absolute}${absolute ? digits : String(Number(digits) + rows)}`;
  return formula
    .split(/("(?:[^"]|"")*")/)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part.replace(REFERENCE, (...match: Array<string | undefined>) => {
            const [, before, cAbs, cLetters, cRowAbs, cRow, fromAbs, from, toAbs, to, rFromAbs, rFrom, rToAbs, rTo] =
              match;
            if (cLetters !== undefined) {
              return `${before}${column(cAbs ?? '', cLetters)}${row(cRowAbs ?? '', cRow ?? '')}`;
            }
            if (from !== undefined) {
              return `${before}${column(fromAbs ?? '', from)}:${column(toAbs ?? '', to ?? '')}`;
            }
            return `${before}${row(rFromAbs ?? '', rFrom ?? '')}:${row(rToAbs ?? '', rTo ?? '')}`;
          }),
    )
    .join('');
}

/** `B12` -> column 1, row 12. */
function parseCellReference(reference: string): { column: number; row: number } | null {
  const match = /^([A-Z]{1,3})(\d+)$/.exec(reference);
  return match ? { column: columnIndex(match[1] as string), row: Number(match[2]) } : null;
}

// --- the workbook -----------------------------------------------------------------------------------------------

/**
 * Reads a workbook: its sheets in workbook order, each as rows of strings. Throws a `ZipError` if the file isn't a
 * workbook (or is encrypted, broken, or unpacks to more than `budget`).
 */
export async function readWorkbook(
  blob: Blob,
  settings: WorkbookSettings,
  budget: UnpackBudget,
  ctx: TaskContext,
  phase: string,
): Promise<Workbook> {
  const entries = await readZipDirectory(blob);
  const root = await relationships(blob, entries, '', budget, ctx);
  const workbookPath =
    [...root.values()].find((rel) => rel.type.endsWith('/officeDocument'))?.target ?? 'xl/workbook.xml';
  const workbookEntry = entries.get(workbookPath);
  if (!workbookEntry) {
    throw new ZipError('not an Excel workbook (no xl/workbook.xml)');
  }

  const sheetRefs: Array<{ name: string; id: string }> = [];
  let date1904 = false;
  await parsePart(blob, workbookEntry, budget, ctx, {
    start(name, attributes) {
      if (name === 'sheet') {
        const id = attributeByLocalName(attributes, 'id');
        if (attributes.name !== undefined && id !== undefined) {
          sheetRefs.push({ name: attributes.name, id });
        }
      } else if (name === 'workbookPr') {
        date1904 = attributes.date1904 === '1' || attributes.date1904 === 'true';
      }
    },
  });
  const rels = await relationships(blob, entries, workbookPath, budget, ctx);
  const partOfType = (type: string) => [...rels.values()].find((rel) => rel.type.endsWith(`/${type}`))?.target;

  const strings = await sharedStrings(blob, entries.get(partOfType('sharedStrings') ?? ''), budget, ctx);
  const dateStyles = await dateStylesOf(blob, entries.get(partOfType('styles') ?? ''), budget, ctx);

  const sheets: RawSheet[] = [];
  let done = 0;
  for (const ref of sheetRefs) {
    ctx.progress(phase, done++, sheetRefs.length);
    const target = rels.get(ref.id)?.target;
    const entry = target === undefined ? undefined : entries.get(target);
    if (!entry || !rels.get(ref.id)?.type.endsWith('/worksheet')) {
      // chart sheets, dialog sheets: no cells
      continue;
    }
    sheets.push(await readSheet(blob, entry, ref.name, { strings, dateStyles, date1904, ...settings }, budget, ctx));
  }
  ctx.progress(phase, sheetRefs.length, sheetRefs.length);
  return { sheets, sizeBytes: blob.size };
}

async function sharedStrings(
  blob: Blob,
  entry: ZipEntry | undefined,
  budget: UnpackBudget,
  ctx: TaskContext,
): Promise<string[]> {
  const strings: string[] = [];
  if (!entry) {
    return strings;
  }
  let parts: string[] | null = null;
  let inText = false;
  let phonetic = 0;
  await parsePart(blob, entry, budget, ctx, {
    start(name) {
      if (name === 'si') {
        parts = [];
      } else if (name === 'rPh') {
        phonetic++;
      } else if (name === 't') {
        inText = phonetic === 0;
      }
    },
    end(name) {
      if (name === 'si') {
        strings.push(decodeEscapes((parts ?? []).join('')));
        parts = null;
      } else if (name === 'rPh') {
        phonetic--;
      } else if (name === 't') {
        inText = false;
      }
    },
    text(text) {
      if (inText) {
        parts?.push(text);
      }
    },
  });
  return strings;
}

/** Per cell style index (`s`): whether its number format shows a date, a time of day, or neither. */
async function dateStylesOf(
  blob: Blob,
  entry: ZipEntry | undefined,
  budget: UnpackBudget,
  ctx: TaskContext,
): Promise<DateStyle[]> {
  const styles: DateStyle[] = [];
  if (!entry) {
    return styles;
  }
  const custom = new Map<number, DateStyle>();
  let inCellXfs = false;
  await parsePart(blob, entry, budget, ctx, {
    start(name, attributes) {
      if (name === 'numFmt' && attributes.numFmtId !== undefined) {
        const code = attributes.formatCode ?? '';
        custom.set(Number(attributes.numFmtId), isTimeFormat(code) ? 'time' : isDateFormat(code) ? 'date' : null);
      } else if (name === 'cellXfs') {
        inCellXfs = true;
      } else if (name === 'xf' && inCellXfs) {
        const id = Number(attributes.numFmtId ?? 0);
        styles.push(custom.get(id) ?? (BUILTIN_TIMES.has(id) ? 'time' : BUILTIN_DATES.has(id) ? 'date' : null));
      }
    },
    end(name) {
      if (name === 'cellXfs') {
        inCellXfs = false;
      }
    },
  });
  return styles;
}

interface SheetContext extends WorkbookSettings {
  strings: string[];
  dateStyles: DateStyle[];
  date1904: boolean;
}

async function readSheet(
  blob: Blob,
  entry: ZipEntry,
  name: string,
  context: SheetContext,
  budget: UnpackBudget,
  ctx: TaskContext,
): Promise<RawSheet> {
  const rows: string[][] = [];
  const lines: number[] = [];
  let width = 0;
  let row: string[] = [];
  let rowNumber = 0;
  let column = -1;
  // the current cell
  let type = '';
  let style = 0;
  let value: string[] = [];
  let formula: string[] | null = null;
  let sharedFormula: { si: string; master: boolean } | null = null;
  let collecting: 'v' | 'f' | 't' | null = null;
  let inline: string[] = [];
  let phonetic = 0;
  const masters = new Map<string, { formula: string; row: number; column: number }>();
  // dates repeat: converted once per value
  const dates = new Map<string, string>();
  const dateOf = (raw: string, style: DateStyle) => {
    const cacheKey = style === 'time' ? `t${raw}` : raw;
    let iso = dates.get(cacheKey);
    if (iso === undefined) {
      // a number Excel can't show as a date (negative, too large) stays a number
      iso = serialToIso(Number(raw), context.date1904, style === 'time') ?? raw;
      if (dates.size < 100_000) {
        dates.set(cacheKey, iso);
      }
    }
    return iso;
  };

  const finishCell = () => {
    let text: string;
    let formulaText = formula?.join('') ?? null;
    if (sharedFormula) {
      if (sharedFormula.master && formulaText !== null && formulaText !== '') {
        masters.set(sharedFormula.si, { formula: formulaText, row: rowNumber, column });
      } else {
        const master = masters.get(sharedFormula.si);
        formulaText = master ? shiftFormula(master.formula, rowNumber - master.row, column - master.column) : null;
      }
    }
    const raw = value.join('');
    if (context.formulas && formulaText !== null && formulaText !== '') {
      text = `=${formulaText}`;
    } else {
      switch (type) {
        case 's':
          text = context.strings[Number(raw)] ?? '';
          break;
        case 'inlineStr':
          text = decodeEscapes(inline.join(''));
          break;
        case 'b':
          text = raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : raw;
          break;
        case 'e':
        case 'str':
        case 'd':
          text = raw;
          break;
        default: {
          const dateStyle = context.dateStyles[style] ?? null;
          text = raw !== '' && dateStyle !== null && Number.isFinite(Number(raw)) ? dateOf(raw, dateStyle) : raw;
        }
      }
    }
    if (text !== '') {
      // the empty cells before it cost memory although the file doesn't hold them (one value in XFD1)
      const gap = column - row.length;
      if (gap > 0) {
        budget.remaining -= gap * PADDING_BYTES;
        if (budget.remaining < 0) {
          throw new UnpackLimitError();
        }
      }
      while (row.length < column) {
        row.push('');
      }
      row[column] = text;
    }
  };

  await parsePart(blob, entry, budget, ctx, {
    start(element, attributes) {
      switch (element) {
        case 'row':
          rowNumber = attributes.r !== undefined ? Number(attributes.r) : rowNumber + 1;
          row = [];
          column = -1;
          break;
        case 'c': {
          const at = attributes.r === undefined ? null : parseCellReference(attributes.r);
          column = at ? at.column : column + 1;
          type = attributes.t ?? 'n';
          style = Number(attributes.s ?? 0);
          value = [];
          formula = null;
          sharedFormula = null;
          inline = [];
          phonetic = 0;
          break;
        }
        case 'v':
          collecting = 'v';
          break;
        case 'f':
          collecting = 'f';
          formula = [];
          if (attributes.t === 'shared' && attributes.si !== undefined) {
            sharedFormula = { si: attributes.si, master: attributes.ref !== undefined };
          }
          break;
        case 't':
          // the reading of a phonetic run (`<rPh>`) isn't part of the value, as in shared strings
          collecting = phonetic === 0 ? 't' : null;
          break;
        case 'rPh':
          phonetic++;
          break;
      }
    },
    end(element) {
      if (element === 'rPh') {
        phonetic--;
      } else if (element === 'v' || element === 'f' || element === 't') {
        collecting = null;
      } else if (element === 'c') {
        finishCell();
      } else if (element === 'row') {
        if (row.some((cell) => cell !== '')) {
          for (let i = 0; i < row.length; i++) {
            row[i] ??= '';
          }
          rows.push(row);
          lines.push(rowNumber);
          width = Math.max(width, row.length);
        }
      }
    },
    text(text) {
      if (collecting === 'v') {
        value.push(text);
      } else if (collecting === 'f') {
        formula?.push(text);
      } else if (collecting === 't') {
        inline.push(text);
      }
    },
  });
  return { name, rows, lines, width };
}

// --- detection --------------------------------------------------------------------------------------------------

/** Named like an Excel workbook: `.xlsx`, `.xlsm`. */
export const isWorkbookName = (name: string): boolean => /\.(xlsx|xlsm)$/i.test(name);

/** `workbook`: an `.xlsx` / `.xlsm` file, or a zip with `xl/workbook.xml`; `empty`: no bytes; else `other`. */
export async function workbookKind(blob: Blob, name: string): Promise<'workbook' | 'empty' | 'other'> {
  if (blob.size === 0) {
    return 'empty';
  }
  if (!(await looksLikeZip(blob))) {
    // a file named .xlsx that isn't a zip is reported as a broken workbook rather than diffed as bytes
    return isWorkbookName(name) ? 'workbook' : 'other';
  }
  if (isWorkbookName(name)) {
    return 'workbook';
  }
  try {
    return (await readZipDirectory(blob)).has('xl/workbook.xml') ? 'workbook' : 'other';
  } catch (error) {
    if (error instanceof ZipError) {
      return 'other';
    }
    throw error;
  }
}

/** Whether both sides are workbooks (an empty side counts as an empty workbook, but not both). */
export async function bothWorkbooks(a: Blob, b: Blob, names: { a: string; b: string }): Promise<boolean> {
  const kindA = await workbookKind(a, names.a);
  if (kindA === 'other') {
    return false;
  }
  const kindB = await workbookKind(b, names.b);
  return kindB !== 'other' && (kindA === 'workbook' || kindB === 'workbook');
}

/** A side that can't be read as a workbook: not a zip, broken, encrypted - or `tooLarge` unpacked. */
export class WorkbookError extends Error {
  readonly side: 'A' | 'B';
  readonly tooLarge: boolean;

  constructor(side: 'A' | 'B', message: string, tooLarge = false) {
    super(
      tooLarge
        ? `The workbooks are too large to compare in the browser: ${side === 'A' ? 'A' : 'together with A, B'} ${message}`
        : `${side} is not a readable Excel workbook (${message})`,
    );
    this.name = 'WorkbookError';
    this.side = side;
    this.tooLarge = tooLarge;
  }
}

/** Reads a side as a workbook (an empty file has no sheets); errors of the file become a `WorkbookError`. */
export async function readWorkbookSide(
  blob: Blob,
  side: 'A' | 'B',
  settings: WorkbookSettings,
  budget: UnpackBudget,
  ctx: TaskContext,
): Promise<Workbook> {
  if (blob.size === 0) {
    return { sheets: [], sizeBytes: 0 };
  }
  try {
    return await readWorkbook(blob, settings, budget, ctx, `parse ${side}`);
  } catch (error) {
    if (error instanceof ZipError || error instanceof ReformatError) {
      throw new WorkbookError(side, error.message, error instanceof UnpackLimitError);
    }
    throw error;
  }
}
