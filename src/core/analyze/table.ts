import { ROW, type TableColumn } from '../diff/table/diff.ts';
import type { TableView } from '../diff/table/view.ts';
import { cellOf } from '../model/table.ts';
import { JsonScalar } from '../model/tree.ts';
import { describe, detectFindings, type PatternAnalysis, type PatternGroup, type ValuePair } from './patterns.ts';

/**
 * Aggregates of a table diff for the views: change patterns per column (with the same detectors as trees: "all
 * +5.0 %", "EUR → USD") and the cell heatmap.
 */

const asString = (value: string) => new JsonScalar('string', JSON.stringify(value));

/**
 * Groups: the changed cells of each column, the added and the removed rows, the added and the removed columns -
 * largest first. `pointer` is the column name (empty for rows / columns as a whole).
 */
export function analyzeTablePatterns(view: TableView): PatternAnalysis {
  const { diff, a, b } = view;
  const cells = new Map<number, { members: number[]; pairs: ValuePair[] }>();
  const rows = { added: [] as number[], removed: [] as number[] };
  const columns = { added: [] as number[], removed: [] as number[] };
  view.eachChange((number, merged, column) => {
    const index = number - 1;
    if (merged < 0) {
      columns[(diff.columns[column] as TableColumn).state === 'added' ? 'added' : 'removed'].push(index);
    } else if (column < 0) {
      rows[diff.state[merged] === ROW.ADDED ? 'added' : 'removed'].push(index);
    } else {
      const entry = cells.get(column) ?? { members: [], pairs: [] };
      const info = diff.columns[column] as TableColumn;
      entry.members.push(index);
      entry.pairs.push({
        a: asString(cellOf(a.rows[diff.rowA[merged] as number], info.a)),
        b: asString(cellOf(b.rows[diff.rowB[merged] as number], info.b)),
      });
      cells.set(column, entry);
    }
  });

  const groups: Array<Omit<PatternGroup, 'id'> & { members: number[] }> = [];
  for (const [column, { members, pairs }] of cells) {
    const name = (diff.columns[column] as TableColumn).name;
    const findings = detectFindings('changed', pairs);
    groups.push({
      kind: 'changed',
      pointer: name,
      display: name,
      count: members.length,
      findings,
      summary: describe('changed', members.length, findings),
      members,
    });
  }
  const whole = (kind: 'added' | 'removed', display: string, members: number[]) => {
    if (members.length > 0) {
      groups.push({
        kind,
        pointer: '',
        display,
        count: members.length,
        findings: [],
        summary: describe(kind, members.length, []),
        members,
      });
    }
  };
  whole('added', 'rows', rows.added);
  whole('removed', 'rows', rows.removed);
  whole('added', 'columns', columns.added);
  whole('removed', 'columns', columns.removed);
  groups.sort((x, y) => y.count - x.count);
  return {
    groups: groups.map(({ kind, pointer, display, count, findings, summary }, id) => ({
      id,
      kind,
      pointer,
      display,
      count,
      findings,
      summary,
    })),
    members: groups.map((group) => group.members),
  };
}

export interface TableHeatmap {
  /** row buckets (each covers `rowsPerBucket` merged rows, the last one fewer) */
  buckets: number;
  rowsPerBucket: number;
  /** merged columns */
  columns: number;
  /** changed cells per bucket and column, row-major: `changed[bucket * columns + column]` */
  changed: Uint32Array;
  /** added / removed rows per bucket */
  added: Uint32Array;
  removed: Uint32Array;
}

/** The changes per region of the table: merged rows in at most `maxBuckets` buckets × all columns. */
export function tableHeatmap(view: TableView, maxBuckets: number): TableHeatmap {
  const { diff } = view;
  const rows = diff.state.length;
  const columns = diff.columns.length;
  const rowsPerBucket = Math.max(1, Math.ceil(rows / Math.max(1, maxBuckets)));
  const buckets = Math.ceil(rows / rowsPerBucket);
  const changed = new Uint32Array(buckets * columns);
  const added = new Uint32Array(buckets);
  const removed = new Uint32Array(buckets);
  const { state, cellStart, cellColumns } = diff;
  for (let r = 0; r < rows; r++) {
    const bucket = Math.floor(r / rowsPerBucket);
    if (state[r] === ROW.ADDED) {
      added[bucket] = (added[bucket] as number) + 1;
    } else if (state[r] === ROW.REMOVED) {
      removed[bucket] = (removed[bucket] as number) + 1;
    } else if (state[r] === ROW.CHANGED) {
      for (let c = cellStart[r] as number; c < (cellStart[r + 1] as number); c++) {
        const at = bucket * columns + (cellColumns[c] as number);
        changed[at] = (changed[at] as number) + 1;
      }
    }
  }
  return { buckets, rowsPerBucket, columns, changed, added, removed };
}

// --- column statistics ------------------------------------------------------------------------------------------

export type ColumnType = 'empty' | 'number' | 'date' | 'boolean' | 'text';

export interface ColumnSide {
  /** the column exists on this side */
  present: boolean;
  /** rows with a value */
  filled: number;
  rows: number;
  /** distinct values, counted up to `MAX_DISTINCT` (`distinctCapped`: there are more) */
  distinct: number;
  distinctCapped: boolean;
  /** what at least 95 % of the values are */
  type: ColumnType;
  /** numbers and ISO dates: the smallest and the largest value as written */
  min: string | null;
  max: string | null;
}

export interface ColumnStats {
  /** merged column index */
  column: number;
  name: string;
  state: TableColumn['state'];
  key: boolean;
  ignored: boolean;
  /** changed cells in this column */
  changed: number;
  a: ColumnSide;
  b: ColumnSide;
}

export const MAX_DISTINCT = 10_000;
const NUMBER = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const BOOLEAN = /^(?:true|false|yes|no)$/i;

/**
 * The row indices, longest rows first (stable, a counting sort by length): the rows that reach column `index` are a
 * prefix - so a single value far right (a table thousands of columns wide) doesn't make every column visit every row.
 */
function longestFirst(rows: readonly (readonly string[])[]): Int32Array {
  let width = 0;
  for (const row of rows) {
    width = Math.max(width, row.length);
  }
  const start = new Int32Array(width + 2);
  for (const row of rows) {
    start[width - row.length + 1] = (start[width - row.length + 1] as number) + 1;
  }
  for (let i = 1; i < start.length; i++) {
    start[i] = (start[i] as number) + (start[i - 1] as number);
  }
  const order = new Int32Array(rows.length);
  rows.forEach((row, i) => {
    const key = width - row.length;
    order[start[key] as number] = i;
    start[key] = (start[key] as number) + 1;
  });
  return order;
}

function sideStats(rows: readonly (readonly string[])[], order: Int32Array, index: number): ColumnSide {
  if (index < 0) {
    return {
      present: false,
      filled: 0,
      rows: rows.length,
      distinct: 0,
      distinctCapped: false,
      type: 'empty',
      min: null,
      max: null,
    };
  }
  const distinct = new Set<string>();
  let capped = false;
  let filled = 0;
  let numbers = 0;
  let dates = 0;
  let booleans = 0;
  let minNumber = Infinity;
  let maxNumber = -Infinity;
  let minNumberText: string | null = null;
  let maxNumberText: string | null = null;
  // rows are visited longest first: among equal numbers written differently (`1`, `1.0`) the first row's wins
  let minNumberRow = -1;
  let maxNumberRow = -1;
  let minDate: string | null = null;
  let maxDate: string | null = null;
  for (const i of order) {
    const row = rows[i];
    if (index >= (row?.length ?? 0)) {
      // this row and all later ones are too short for the column
      break;
    }
    const value = cellOf(row, index).trim();
    if (value === '') {
      continue;
    }
    filled++;
    if (!capped) {
      distinct.add(value);
      capped = distinct.size > MAX_DISTINCT;
    }
    if (NUMBER.test(value)) {
      numbers++;
      const n = Number(value);
      if (n < minNumber || (n === minNumber && i < minNumberRow)) {
        minNumber = n;
        minNumberText = value;
        minNumberRow = i;
      }
      if (n > maxNumber || (n === maxNumber && i < maxNumberRow)) {
        maxNumber = n;
        maxNumberText = value;
        maxNumberRow = i;
      }
    } else if (ISO_DATE.test(value)) {
      dates++;
      if (minDate === null || value < minDate) {
        minDate = value;
      }
      if (maxDate === null || value > maxDate) {
        maxDate = value;
      }
    } else if (BOOLEAN.test(value)) {
      booleans++;
    }
  }
  const share = (n: number) => filled > 0 && n >= 0.95 * filled;
  const type: ColumnType =
    filled === 0 ? 'empty' : share(numbers) ? 'number' : share(dates) ? 'date' : share(booleans) ? 'boolean' : 'text';
  return {
    present: true,
    filled,
    rows: rows.length,
    distinct: capped ? MAX_DISTINCT : distinct.size,
    distinctCapped: capped,
    type,
    min: type === 'number' ? minNumberText : type === 'date' ? minDate : null,
    max: type === 'number' ? maxNumberText : type === 'date' ? maxDate : null,
  };
}

/** Per merged column: both sides' fill rate, distinct values, type and range, and the changed cells. */
export function columnStats(view: TableView): ColumnStats[] {
  const { diff, a, b } = view;
  const changed = new Array<number>(diff.columns.length).fill(0);
  const orderA = longestFirst(a.rows);
  const orderB = longestFirst(b.rows);
  for (const column of diff.cellColumns) {
    changed[column] = (changed[column] as number) + 1;
  }
  return diff.columns.map((column, index) => ({
    column: index,
    name: column.name,
    state: column.state,
    key: column.key,
    ignored: column.ignored,
    changed: changed[index] as number,
    a: sideStats(a.rows, orderA, column.a),
    b: sideStats(b.rows, orderB, column.b),
  }));
}
