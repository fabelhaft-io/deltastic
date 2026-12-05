import { columnNames, type Table } from '../../model/table.ts';
import type { TaskContext } from '../../model/task.ts';
import { CsvTokenizer, looksLikeValue } from '../../reformat/csv.ts';
import type { SinkResult, TextSink } from '../text/lines.ts';
import { readText, type TextEncoding } from '../text/read.ts';

/** Whether the first row holds the column names: detected, or chosen. */
export type HeaderSetting = 'auto' | 'yes' | 'no';

export interface CsvTable {
  table: Table;
  encoding: TextEncoding;
  sizeBytes: number;
  delimiter: string;
  /** blank lines, left out */
  blankLines: number;
}

/**
 * Column names, not data: at least half of the fields filled, and none of them a number, date or time
 * (`looksLikeValue`). Names may repeat or be missing (exported files have such headers); `columnNames` makes them
 * unique.
 */
export function looksLikeHeaderRow(fields: readonly string[]): boolean {
  const names = fields.map((field) => field.trim()).filter((name) => name !== '');
  return names.length > 0 && names.length * 2 >= fields.length && names.every((name) => !looksLikeValue(name));
}

/** Collects the records of a CSV file as a table. */
class TableBuilder implements TextSink {
  readonly tokenizer: CsvTokenizer;
  private readonly header: HeaderSetting;
  private first: string[] | null = null;
  private decided = false;
  hasHeader = false;
  readonly rows: string[][] = [];
  readonly lines: number[] = [];
  width = 0;
  blankLines = 0;

  constructor(delimiter: string, header: HeaderSetting) {
    this.header = header;
    this.tokenizer = new CsvTokenizer(delimiter, (fields, line) => this.record(fields, line));
  }

  push(chunk: string): void {
    this.tokenizer.push(chunk);
  }

  end(): SinkResult {
    this.tokenizer.end();
    return { lines: [], eols: new Uint8Array(0) };
  }

  private record(fields: string[], line: number): void {
    if (fields.length === 1 && fields[0] === '') {
      this.blankLines++;
      return;
    }
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i] as string;
      if (field.includes('\r')) {
        // a line break inside quotes is the same value whether the file uses CRLF, CR or LF
        fields[i] = field.replace(/\r\n?/g, '\n');
      }
    }
    if (!this.decided) {
      this.decided = true;
      this.hasHeader = this.header === 'yes' || (this.header === 'auto' && looksLikeHeaderRow(fields));
      if (this.hasHeader) {
        this.first = fields;
        this.width = fields.length;
        return;
      }
    }
    if (fields.length > this.width) {
      this.width = fields.length;
    }
    this.rows.push(fields);
    this.lines.push(line);
  }

  table(): Table {
    return {
      columns: columnNames(this.first, this.width),
      header: this.hasHeader,
      rows: this.rows,
      lines: Int32Array.from(this.lines),
      unit: 'line',
    };
  }
}

/**
 * Reads a CSV / TSV file as a table: records split by `delimiter` (RFC 4180, lenient), blank lines left out, the
 * first row as column names if `header` says so (`auto`: if it looks like names - see `looksLikeHeader`). Null for
 * a binary file; throws a `ReformatError` for a quoted field that never ends.
 */
export async function readCsvTable(
  blob: Blob,
  delimiter: string,
  header: HeaderSetting,
  ctx: TaskContext,
  phase: string,
): Promise<CsvTable | null> {
  let builder = new TableBuilder(delimiter, header);
  const result = await readText(blob, ctx, phase, undefined, () => {
    // a fresh builder per attempt: readText decodes again if UTF-8 fails
    builder = new TableBuilder(delimiter, header);
    return builder;
  });
  if (result.kind === 'binary') {
    return null;
  }
  return {
    table: builder.table(),
    encoding: result.file.encoding,
    sizeBytes: blob.size,
    delimiter,
    blankLines: builder.blankLines,
  };
}

/** For tests: a CSV string as a table. */
export function parseCsvTable(text: string, delimiter = ',', header: HeaderSetting = 'auto'): Table {
  const builder = new TableBuilder(delimiter, header);
  builder.push(text);
  builder.end();
  return builder.table();
}
