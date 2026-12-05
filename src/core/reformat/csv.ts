import { EOL } from '../formats/text/lines.ts';
import { indentUnit, ReformatError, type Indent, type SinkResult, type TextSink } from './output.ts';

/**
 * CSV / TSV reformatting (CLAUDE.md, "Reformat"): a streaming RFC 4180 tokenizer - quoted fields with `""`
 * escapes and line breaks, any of `\n`, `\r\n`, `\r` between records - and three layouts:
 *
 * - `records`: one record per line, written with one delimiter and quotes only where needed
 * - `aligned`: like `records`, columns padded to a common width (shared by both sides, see `alignLines`)
 * - `fields`: one field per line, `name: value`, the first field of a record unindented - a changed cell is
 *   exactly one changed line
 *
 * Line breaks inside a field are shown as {@link LINE_BREAK_MARK}, so a record never spans lines. The tokenizer
 * is lenient like spreadsheet programs (a quote inside an unquoted field is text, text after a closing quote is
 * appended); the only error is a quoted field that never ends.
 */

export type CsvLayout = 'records' | 'aligned' | 'fields';

export interface CsvOptions {
  /** delimiter of this side's input */
  delimiter: string;
  /** delimiter written (the same for both sides) */
  output: string;
  layout: CsvLayout;
  indent: Indent;
}

export const LINE_BREAK_MARK = '⏎';
/** aligned: columns are padded at most to this width, longer values just stick out */
export const MAX_ALIGN_WIDTH = 40;
/** aligned: separates the fields of a line until `alignLines` pads them */
const FIELD_SEPARATOR = '\u0000';

const FieldState = { Start: 0, Unquoted: 1, Quoted: 2, QuoteSeen: 3 } as const;
type FieldState = (typeof FieldState)[keyof typeof FieldState];

const QUOTE = 34;
const LF = 10;
const CR = 13;

/**
 * The streaming RFC 4180 tokenizer: text in, records out (`onRecord(fields, line)`, `line`: 1-based, where the
 * record starts). Used by Reformat and by the table model.
 */
export class CsvTokenizer {
  private readonly delimiter: number;
  private readonly onRecord: (fields: string[], line: number) => void;

  private state: FieldState = FieldState.Start;
  /** the previous chunk ended with CR: a LF at the start of the next one belongs to it */
  private skipLF = false;
  /** the previous chunk ended with CR inside a quoted field (the line was counted at the CR) */
  private quotedCR = false;
  private parts: string[] = [];
  private record: string[] = [];
  private recordLine = 1;

  /** input position, for the error of an unterminated quoted field */
  private consumed = 0;
  private line = 1;
  private lineStart = 0;
  private quoteLine = 0;
  private quoteColumn = 0;

  constructor(delimiter: string, onRecord: (fields: string[], line: number) => void) {
    this.delimiter = delimiter.charCodeAt(0);
    this.onRecord = onRecord;
  }

  push(chunk: string): void {
    const n = chunk.length;
    const delimiter = this.delimiter;
    let start = 0;
    let i = 0;
    const quotedCR = this.quotedCR;
    this.quotedCR = false;
    if (this.skipLF) {
      this.skipLF = false;
      if (chunk.charCodeAt(0) === LF) {
        // the line was counted at the CR
        i = 1;
        this.lineStart = this.consumed + 1;
        this.recordLine = this.line;
      }
    }
    while (i < n) {
      const c = chunk.charCodeAt(i);
      switch (this.state) {
        case FieldState.Start:
          if (this.record.length === 0) {
            this.recordLine = this.line;
          }
          if (c === QUOTE) {
            this.state = FieldState.Quoted;
            this.quoteLine = this.line;
            this.quoteColumn = this.consumed + i - this.lineStart + 1;
            start = ++i;
          } else {
            this.state = FieldState.Unquoted;
            start = i;
          }
          break;
        case FieldState.Unquoted:
          if (c === delimiter) {
            this.endField(chunk.slice(start, i));
            this.state = FieldState.Start;
            i++;
          } else if (c === LF || c === CR) {
            this.endField(chunk.slice(start, i));
            this.endRecord();
            i = this.lineBreak(chunk, i);
          } else {
            i++;
          }
          break;
        case FieldState.Quoted:
          if (c === QUOTE) {
            this.parts.push(chunk.slice(start, i));
            this.state = FieldState.QuoteSeen;
          } else if (c === CR) {
            // a line break of its own, or the start of CRLF (counted once, here)
            this.newline(i + 1);
          } else if (c === LF) {
            if (i > 0 ? chunk.charCodeAt(i - 1) === CR : quotedCR) {
              this.lineStart = this.consumed + i + 1;
            } else {
              this.newline(i + 1);
            }
          }
          i++;
          break;
        case FieldState.QuoteSeen:
          if (c === QUOTE) {
            // `""` inside quotes
            this.parts.push('"');
            this.state = FieldState.Quoted;
            start = ++i;
          } else if (c === delimiter) {
            this.endField('');
            this.state = FieldState.Start;
            i++;
          } else if (c === LF || c === CR) {
            this.endField('');
            this.endRecord();
            i = this.lineBreak(chunk, i);
          } else {
            // text after the closing quote: kept, like spreadsheet programs do
            this.state = FieldState.Unquoted;
            start = i;
          }
          break;
      }
    }
    if (this.state === FieldState.Unquoted || this.state === FieldState.Quoted) {
      this.parts.push(chunk.slice(start));
    }
    this.quotedCR = n === 0 ? quotedCR : this.state === FieldState.Quoted && chunk.charCodeAt(n - 1) === CR;
    this.consumed += n;
  }

  /** Ends the last record; throws a `ReformatError` if a quoted field never ends. */
  end(): void {
    if (this.state === FieldState.Quoted) {
      throw new ReformatError('quoted field is not closed', this.quoteLine, this.quoteColumn);
    }
    if (this.state !== FieldState.Start || this.record.length > 0 || this.parts.length > 0) {
      // the last record without a line break, or a record ending with a delimiter
      this.endField('');
      this.endRecord();
    }
  }

  /** Handles CR, LF or CRLF at `i` after a record; returns the index after it. */
  private lineBreak(chunk: string, i: number): number {
    this.state = FieldState.Start;
    if (chunk.charCodeAt(i) === CR) {
      if (i + 1 === chunk.length) {
        this.skipLF = true;
      } else if (chunk.charCodeAt(i + 1) === LF) {
        this.newline(i + 2);
        return i + 2;
      }
    }
    this.newline(i + 1);
    return i + 1;
  }

  private newline(nextIndex: number): void {
    this.line++;
    this.lineStart = this.consumed + nextIndex;
  }

  private endField(piece: string): void {
    const value = this.parts.length > 0 ? this.parts.join('') + piece : piece;
    this.parts = [];
    this.record.push(value);
  }

  private endRecord(): void {
    const record = this.record;
    this.record = [];
    this.onRecord(record, this.recordLine);
  }
}

export class CsvFormatter implements TextSink {
  private readonly tokenizer: CsvTokenizer;
  private readonly output: string;
  private readonly layout: CsvLayout;
  private readonly unit: string;
  private readonly lines: string[] = [];

  /** fields with line breaks */
  private lineBreaks = 0;
  private header: string[] | null = null;
  private headerChecked = false;
  /** aligned: widest rendered field per column (capped) */
  readonly widths: number[] = [];

  constructor(options: CsvOptions) {
    this.tokenizer = new CsvTokenizer(options.delimiter, (record) => this.endRecord(record));
    this.output = options.output;
    this.layout = options.layout;
    this.unit = indentUnit(options.indent);
  }

  push(chunk: string): void {
    this.tokenizer.push(chunk);
  }

  end(): SinkResult {
    this.tokenizer.end();
    const notes: string[] = [];
    if (this.lineBreaks > 0) {
      notes.push(
        `line breaks inside ${this.lineBreaks} ${this.lineBreaks === 1 ? 'field' : 'fields'} shown as ${LINE_BREAK_MARK}`,
      );
    }
    if (this.layout === 'fields' && this.headerChecked) {
      notes.push(this.header ? 'the first row holds the column names' : 'no header row found: columns are numbered');
    }
    return { lines: this.lines, eols: new Uint8Array(this.lines.length).fill(EOL.LF), notes };
  }

  private endRecord(record: string[]): void {
    switch (this.layout) {
      case 'records':
        this.lines.push(record.map((value) => this.render(value)).join(this.output));
        return;
      case 'aligned': {
        const rendered = record.map((value) => this.render(value).replaceAll(FIELD_SEPARATOR, '␀'));
        for (let i = 0; i < rendered.length - 1; i++) {
          this.widths[i] = Math.max(this.widths[i] ?? 0, Math.min(MAX_ALIGN_WIDTH, (rendered[i] as string).length));
        }
        this.lines.push(rendered.join(FIELD_SEPARATOR));
        return;
      }
      case 'fields':
        this.fieldsRecord(record);
    }
  }

  private fieldsRecord(record: string[]): void {
    if (!this.headerChecked) {
      this.headerChecked = true;
      if (looksLikeHeader(record)) {
        this.header = record;
        this.lines.push(`columns: ${record.map((value) => this.render(value)).join(this.output)}`);
        return;
      }
    }
    if (record.length === 1 && record[0] === '') {
      // a blank line
      return;
    }
    record.forEach((value, i) => {
      const name = this.header?.[i] ?? `column ${i + 1}`;
      const shown = this.breaks(value);
      this.lines.push(`${i === 0 ? '' : this.unit}${this.breaks(name)}:${shown === '' ? '' : ` ${shown}`}`);
    });
  }

  /** A field as written: line breaks marked, quoted only if needed. */
  private render(value: string): string {
    const shown = this.breaks(value);
    if (shown.includes(this.output) || shown.includes('"')) {
      return `"${shown.replaceAll('"', '""')}"`;
    }
    return shown;
  }

  private breaks(value: string): string {
    if (!value.includes('\n') && !value.includes('\r')) {
      return value;
    }
    this.lineBreaks++;
    return value.replace(/\r\n|\r|\n/g, LINE_BREAK_MARK);
  }
}

const NUMBER_LIKE = /^[-+]?[\d.,\s%$€£]+$/;
// year first (`2024-03-31`, `2024/3/31`), day or month first (`31.03.2024`, `1/2/24`), a month name (`31-Mar-2024`)
const DATE = [
  String.raw`\d{4}[-/.]\d{1,2}[-/.]\d{1,2}`,
  String.raw`\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}`,
  String.raw`\d{1,2}[-. ][A-Za-z]{3,9}\.?[-. ]\d{2,4}`,
].join('|');
const TIME = String.raw`\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:\s*[AaPp]\.?[Mm]\.?)?(?:Z|[+-]\d{2}:?\d{2})?`;
const DATE_OR_TIME = new RegExp(String.raw`^(?:(?:${DATE})(?:(?:T|\s+)${TIME})?|${TIME})$`);

/**
 * Whether a (trimmed) field looks like data rather than a column name: a number (`1,5`, `-3 %`, `€ 9.99`), a date
 * (`2024-03-31`, `31.03.2024`, `1/2/2024`, `31-Mar-2024`, also with a time) or a time of day (`12:30`, `8:15:00 PM`).
 */
export function looksLikeValue(field: string): boolean {
  return NUMBER_LIKE.test(field) || DATE_OR_TIME.test(field);
}

/** Column names, not data: all non-empty, all different, none a number, date or time. */
export function looksLikeHeader(record: string[]): boolean {
  const names = record.map((value) => value.trim());
  return (
    names.length > 0 &&
    names.every((name) => name !== '' && !looksLikeValue(name)) &&
    new Set(names).size === names.length
  );
}

/**
 * Pads the fields of `aligned` lines to the common column widths (the maximum over both sides, so equal records
 * stay equal lines) and joins them with the delimiter. Replaces the lines in place.
 */
export function alignLines(lines: string[], widths: number[], delimiter: string): void {
  for (let i = 0; i < lines.length; i++) {
    const fields = (lines[i] as string).split(FIELD_SEPARATOR);
    const last = fields.length - 1;
    lines[i] = fields
      .map((field, column) =>
        column === last ? field : `${field}${delimiter}`.padEnd((widths[column] ?? 0) + delimiter.length + 1),
      )
      .join('');
  }
}

/** Counts fields per record (quote-aware) and notes line breaks inside quoted fields. */
export function scanCsv(
  text: string,
  delimiter: string,
  maxRecords: number,
): { counts: number[]; quotedBreak: boolean } {
  const d = delimiter.charCodeAt(0);
  const counts: number[] = [];
  let quotedBreak = false;
  let fields = 1;
  let fieldStart = true;
  let inQuotes = false;
  let empty = true;
  for (let i = 0; i < text.length && counts.length < maxRecords; i++) {
    const c = text.charCodeAt(i);
    if (inQuotes) {
      if (c === QUOTE) {
        if (text.charCodeAt(i + 1) === QUOTE) {
          i++;
        } else {
          inQuotes = false;
        }
      } else if (c === LF || c === CR) {
        quotedBreak = true;
      }
      continue;
    }
    if (c === QUOTE && fieldStart) {
      inQuotes = true;
      fieldStart = false;
      empty = false;
    } else if (c === d) {
      fields++;
      fieldStart = true;
      empty = false;
    } else if (c === LF || c === CR) {
      if (!empty) {
        counts.push(fields);
      }
      fields = 1;
      fieldStart = true;
      empty = true;
    } else {
      fieldStart = false;
      empty = false;
    }
  }
  if (!empty && !inQuotes && counts.length < maxRecords) {
    counts.push(fields);
  }
  return { counts, quotedBreak };
}

const DELIMITERS = [',', ';', '\t', '|'];

/**
 * The delimiter whose field count is the same in most records (at least 80 % of them, with 2+ fields), or null.
 * Only complete lines of the head count.
 */
export function detectDelimiter(head: string): string | null {
  const cut = head.lastIndexOf('\n');
  const text = cut > 0 ? head.slice(0, cut) : head;
  let best: string | null = null;
  let bestScore = 0;
  for (const delimiter of DELIMITERS) {
    const { counts } = scanCsv(text, delimiter, 50);
    if (counts.length === 0) {
      continue;
    }
    const frequency = new Map<number, number>();
    for (const count of counts) {
      frequency.set(count, (frequency.get(count) ?? 0) + 1);
    }
    let mode = 0;
    let modeCount = 0;
    for (const [count, times] of frequency) {
      if (times > modeCount || (times === modeCount && count > mode)) {
        mode = count;
        modeCount = times;
      }
    }
    const share = modeCount / counts.length;
    const score = share * 1000 + mode;
    if (mode >= 2 && share >= 0.8 && score > bestScore) {
      best = delimiter;
      bestScore = score;
    }
  }
  return best;
}

export function createCsvFormatter(options: CsvOptions): CsvFormatter {
  return new CsvFormatter(options);
}
