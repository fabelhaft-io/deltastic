/**
 * A table (CLAUDE.md, "Model"): CSV / TSV, later an Excel sheet. Values are strings, as written in the file.
 */
export interface Table {
  /** column names: from the header row, else `column 1`, `column 2`, ...; unique (a repeated name gets ` (2)`) */
  columns: string[];
  /** the first row was read as the column names */
  header: boolean;
  /** the data rows; a row may be shorter than `columns` (missing cells are empty) */
  rows: string[][];
  /** per row: where it is in the file - the 1-based line where it starts (CSV), or the row number (Excel) */
  lines: Int32Array;
  /** what `lines` counts, for labels: `line 12` / `row 12` */
  unit: 'line' | 'row';
}

/** A cell's value; missing cells are empty. */
export function cellOf(row: readonly string[] | undefined, column: number): string {
  return row?.[column] ?? '';
}

/** `column 1`, `column 2`, ... */
export const numberedColumn = (index: number): string => `column ${index + 1}`;

/**
 * Column names from a header row: empty names numbered, repeated names made unique (`name (2)`); columns beyond the
 * header (longer rows) are numbered.
 */
export function columnNames(header: readonly string[] | null, width: number): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < width; i++) {
    const given = header?.[i]?.trim() ?? '';
    const base = given === '' ? numberedColumn(i) : given;
    let name = base;
    for (let n = 2; seen.has(name); n++) {
      name = `${base} (${n})`;
    }
    seen.add(name);
    names.push(name);
  }
  return names;
}
