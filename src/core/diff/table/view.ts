import { RULER } from '../text/layout.ts';
import { cellOf, type Table } from '../../model/table.ts';
import { ROW, type RowState, type TableColumn, type TableDiff } from './diff.ts';

/**
 * The table view of a table diff (CLAUDE.md, "Table diff"): the merged rows and columns, the numbered changes and
 * the layout of the grid (unchanged rows folded). Everything is answered page by page; the UI holds no table.
 *
 * Changes are numbered: first the added / removed columns (in column order), then per merged row its changed
 * cells (in column order), or the row itself if it was added / removed.
 */

export type TableChangeKind = 'changed' | 'added' | 'removed';
export type TableChangeFilter = TableChangeKind | 'all';

export interface TableChangeEntry {
  /** 1-based */
  number: number;
  kind: TableChangeKind;
  target: 'cell' | 'row' | 'column';
  /** the row: its key value(s), or `line 12` / `row 12` (in B; in A if removed); null for a column */
  row: string | null;
  /** the column's name; null for a row */
  column: string | null;
  /** the values: a cell's, or for a row its first cells (`a · b · c`), for a column its first values */
  a: string | null;
  b: string | null;
  /** the merged row (-1 for a column) and merged column (-1 for a row) */
  merged: number;
  columnIndex: number;
}

export const CELL = { SAME: 0, CHANGED: 1, ADDED: 2, REMOVED: 3, IGNORED: 4 } as const;
export type CellState = (typeof CELL)[keyof typeof CELL];

export interface TableCell {
  /** the value shown: B's, or A's where only A has it */
  value: string;
  /** A's value of a changed cell */
  old?: string;
  state: CellState;
}

export type TableRow =
  | {
      kind: 'row';
      merged: number;
      state: RowState;
      /** where the row is in A / B (CSV: its line, Excel: its row number), null if the side doesn't have it */
      a: number | null;
      b: number | null;
      /** the first change of the row (its first changed cell), for selecting it */
      change: number | null;
      /** the merged columns of its changed cells, in order: cell `changedColumns[i]` is change `change + i` */
      changedColumns: number[];
      /** the requested columns' cells, in request order */
      cells: TableCell[];
    }
  | { kind: 'fold'; fold: number; count: number };

/** Column info for the grid header. */
export interface TableColumnInfo extends TableColumn {
  /** the change number of an added / removed column */
  change: number | null;
}

/** Values are cut to this length in rows and change entries. */
const MAX_VALUE = 500;
/** Cells of a row shown in its change entry. */
const ROW_PREVIEW_CELLS = 4;
/** Unchanged rows kept around changed ones in "changes only" mode. */
const CONTEXT = 1;

const cut = (value: string): string => (value.length > MAX_VALUE ? `${value.slice(0, MAX_VALUE)}…` : value);

export class TableView {
  readonly diff: TableDiff;
  readonly a: Table;
  readonly b: Table;
  /** merged indices of added / removed columns (not ignored ones): changes 1 .. columnChanges.length */
  private readonly columnChanges: number[];
  /** per merged row: the number of changes before it (changes of row r: prefix[r] + 1 .. prefix[r + 1]) */
  private readonly prefix: Int32Array;
  private readonly keyIndices: number[];
  /** per kind: the 1-based numbers of its changes, built when a filter needs it */
  private readonly byKind = new Map<TableChangeKind, Int32Array>();
  readonly changeCount: number;

  constructor(diff: TableDiff, a: Table, b: Table) {
    this.diff = diff;
    this.a = a;
    this.b = b;
    this.columnChanges = diff.columns.flatMap((column, index) =>
      column.state === 'same' || column.ignored ? [] : [index],
    );
    const rows = diff.state.length;
    this.prefix = new Int32Array(rows + 1);
    let count = this.columnChanges.length;
    for (let r = 0; r < rows; r++) {
      this.prefix[r] = count;
      count += this.changesOfRow(r);
    }
    this.prefix[rows] = count;
    this.changeCount = count;
    this.keyIndices = diff.keyColumns.map((name) => diff.columns.findIndex((column) => column.name === name));
  }

  private changesOfRow(r: number): number {
    const state = this.diff.state[r];
    if (state === ROW.CHANGED) {
      return (this.diff.cellStart[r + 1] as number) - (this.diff.cellStart[r] as number);
    }
    return state === ROW.ADDED || state === ROW.REMOVED ? 1 : 0;
  }

  columns(): TableColumnInfo[] {
    return this.diff.columns.map((column, index) => {
      const at = this.columnChanges.indexOf(index);
      return { ...column, change: at < 0 ? null : at + 1 };
    });
  }

  counts(): Record<TableChangeKind, number> {
    const { stats } = this.diff;
    return {
      changed: stats.cellsChanged,
      added: stats.rowsAdded + stats.columnsAdded,
      removed: stats.rowsRemoved + stats.columnsRemoved,
    };
  }

  /** The merged row a change belongs to (binary search over `prefix`), -1 for a column change. */
  rowOfChange(number: number): number {
    if (number <= this.columnChanges.length) {
      return -1;
    }
    let low = 0;
    let high = this.diff.state.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >>> 1;
      if ((this.prefix[mid] as number) < number) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    return low;
  }

  /** Where change `number` is: merged row (-1 for a column) and merged column (-1 for a whole row). */
  locate(number: number): { merged: number; column: number } | null {
    if (number < 1 || number > this.changeCount) {
      return null;
    }
    if (number <= this.columnChanges.length) {
      return { merged: -1, column: this.columnChanges[number - 1] as number };
    }
    const r = this.rowOfChange(number);
    if (this.diff.state[r] !== ROW.CHANGED) {
      return { merged: r, column: -1 };
    }
    const offset = number - (this.prefix[r] as number) - 1;
    return { merged: r, column: this.diff.cellColumns[(this.diff.cellStart[r] as number) + offset] as number };
  }

  entry(number: number): TableChangeEntry | null {
    const at = this.locate(number);
    if (!at) {
      return null;
    }
    const { diff } = this;
    if (at.merged < 0) {
      const column = diff.columns[at.column] as TableColumn;
      const added = column.state === 'added';
      return {
        number,
        kind: added ? 'added' : 'removed',
        target: 'column',
        row: null,
        column: column.name,
        a: added ? null : this.columnPreview(this.a, column.a),
        b: added ? this.columnPreview(this.b, column.b) : null,
        merged: -1,
        columnIndex: at.column,
      };
    }
    const state = diff.state[at.merged];
    const rowA = diff.rowA[at.merged] as number;
    const rowB = diff.rowB[at.merged] as number;
    if (at.column < 0) {
      const added = state === ROW.ADDED;
      return {
        number,
        kind: added ? 'added' : 'removed',
        target: 'row',
        row: this.rowLabel(at.merged),
        column: null,
        a: added ? null : this.rowPreview(this.a, rowA, 'a'),
        b: added ? this.rowPreview(this.b, rowB, 'b') : null,
        merged: at.merged,
        columnIndex: -1,
      };
    }
    const column = diff.columns[at.column] as TableColumn;
    return {
      number,
      kind: 'changed',
      target: 'cell',
      row: this.rowLabel(at.merged),
      column: column.name,
      a: cut(cellOf(this.a.rows[rowA], column.a)),
      b: cut(cellOf(this.b.rows[rowB], column.b)),
      merged: at.merged,
      columnIndex: at.column,
    };
  }

  /** The kind of change `number`, without building its entry. */
  kindOf(number: number): TableChangeKind {
    if (number <= this.columnChanges.length) {
      const column = this.diff.columns[this.columnChanges[number - 1] as number];
      return column?.state === 'added' ? 'added' : 'removed';
    }
    const state = this.diff.state[this.rowOfChange(number)];
    return state === ROW.ADDED ? 'added' : state === ROW.REMOVED ? 'removed' : 'changed';
  }

  /**
   * A page of the change list (0-based `from`): all changes, those of one kind, or `only` these (0-based change
   * indices, e.g. a pattern group).
   */
  changes(from: number, count: number, filter: TableChangeFilter, only: ArrayLike<number> | null): TableChangeEntry[] {
    const entries: TableChangeEntry[] = [];
    const list = only ?? (filter === 'all' ? null : this.numbersOf(filter));
    const total = list ? list.length : this.changeCount;
    for (let i = from; i < Math.min(total, from + count); i++) {
      const number = list ? (only ? (list[i] as number) + 1 : (list[i] as number)) : i + 1;
      const entry = this.entry(number);
      if (entry) {
        entries.push(entry);
      }
    }
    return entries;
  }

  private numbersOf(kind: TableChangeKind): Int32Array {
    let numbers = this.byKind.get(kind);
    if (!numbers) {
      const list: number[] = [];
      for (let number = 1; number <= this.columnChanges.length; number++) {
        if (this.kindOf(number) === kind) {
          list.push(number);
        }
      }
      const rowState = kind === 'changed' ? ROW.CHANGED : kind === 'added' ? ROW.ADDED : ROW.REMOVED;
      for (let r = 0; r < this.diff.state.length; r++) {
        if (this.diff.state[r] === rowState) {
          for (let number = (this.prefix[r] as number) + 1; number <= (this.prefix[r + 1] as number); number++) {
            list.push(number);
          }
        }
      }
      numbers = Int32Array.from(list);
      this.byKind.set(kind, numbers);
    }
    return numbers;
  }

  /** `line 12` / `row 12` (where it is in B, in A if removed), or the key value(s) if rows are matched by key. */
  rowLabel(merged: number): string {
    const { diff } = this;
    const rowB = diff.rowB[merged] as number;
    const rowA = diff.rowA[merged] as number;
    const [table, row, side] = rowB >= 0 ? [this.b, rowB, 'b' as const] : [this.a, rowA, 'a' as const];
    if (this.keyIndices.length > 0) {
      return this.keyIndices
        .map((index) => cut(cellOf(table.rows[row], (diff.columns[index] as TableColumn)[side])))
        .join(' / ');
    }
    return `${table.unit} ${table.lines[row] ?? row + 1}`;
  }

  private rowPreview(table: Table, row: number, side: 'a' | 'b'): string {
    const values: string[] = [];
    for (const column of this.diff.columns) {
      if (column[side] >= 0 && values.length < ROW_PREVIEW_CELLS) {
        values.push(cut(cellOf(table.rows[row], column[side])));
      }
    }
    const width = side === 'a' ? this.a.columns.length : this.b.columns.length;
    return `${values.join(' · ')}${width > ROW_PREVIEW_CELLS ? ' · …' : ''}`;
  }

  private columnPreview(table: Table, column: number): string {
    const values = table.rows.slice(0, ROW_PREVIEW_CELLS).map((row) => cut(cellOf(row, column)));
    return `${values.join(' · ')}${table.rows.length > ROW_PREVIEW_CELLS ? ' · …' : ''}`;
  }

  /** The cells of merged row `merged` for the given merged columns. */
  cells(merged: number, columns: readonly number[]): TableCell[] {
    const { diff } = this;
    const state = diff.state[merged];
    const rowA = this.a.rows[diff.rowA[merged] as number];
    const rowB = this.b.rows[diff.rowB[merged] as number];
    let changed: Set<number> | null = null;
    if (state === ROW.CHANGED) {
      changed = new Set(diff.cellColumns.subarray(diff.cellStart[merged], diff.cellStart[merged + 1]));
    }
    return columns.map((index): TableCell => {
      const column = diff.columns[index];
      if (!column) {
        return { value: '', state: CELL.SAME };
      }
      if (column.ignored && column.state !== 'same' && state !== ROW.ADDED && state !== ROW.REMOVED) {
        // an added / removed column that is ignored doesn't count as a change
        return { value: cut(column.b >= 0 ? cellOf(rowB, column.b) : cellOf(rowA, column.a)), state: CELL.IGNORED };
      }
      if (state === ROW.ADDED || column.state === 'added') {
        return { value: column.b >= 0 ? cut(cellOf(rowB, column.b)) : '', state: CELL.ADDED };
      }
      if (state === ROW.REMOVED || column.state === 'removed') {
        return { value: column.a >= 0 ? cut(cellOf(rowA, column.a)) : '', state: CELL.REMOVED };
      }
      const value = cut(cellOf(rowB, column.b));
      if (changed?.has(index)) {
        return { value, old: cut(cellOf(rowA, column.a)), state: CELL.CHANGED };
      }
      return { value, state: column.ignored ? CELL.IGNORED : CELL.SAME };
    });
  }

  layout(changesOnly: boolean, expanded: ReadonlySet<number>): TableLayout {
    return new TableLayout(this, changesOnly, expanded);
  }

  /**
   * Every change in order: `merged` -1 for a column, `column` -1 for a whole row. Linear, for analyses and exports.
   */
  eachChange(visit: (number: number, merged: number, column: number) => void): void {
    let number = 0;
    for (const column of this.columnChanges) {
      visit(++number, -1, column);
    }
    const { state, cellStart, cellColumns } = this.diff;
    for (let r = 0; r < state.length; r++) {
      if (state[r] === ROW.CHANGED) {
        for (let c = cellStart[r] as number; c < (cellStart[r + 1] as number); c++) {
          visit(++number, r, cellColumns[c] as number);
        }
      } else if (state[r] !== ROW.SAME) {
        visit(++number, r, -1);
      }
    }
  }

  /** The first change of a merged row (null if it has none). */
  firstChangeOf(merged: number): number | null {
    return this.changesOfRow(merged) > 0 ? (this.prefix[merged] as number) + 1 : null;
  }
}

/** Requested columns per `rows` request at most. */
export const MAX_COLUMNS_PER_REQUEST = 200;

/**
 * The rows of the grid: all merged rows, or ("changes only") the changed ones with `CONTEXT` unchanged rows around
 * them and folds for the rest, unless a fold is expanded (fold id = its first merged row).
 */
export class TableLayout {
  private readonly view: TableView;
  /** per display row: the merged row (>= 0), or `-(fold + 1)` */
  private readonly display: Int32Array;
  private readonly folds: Array<{ start: number; count: number }> = [];
  readonly totalRows: number;
  /** display rows of the rows with changes, for the ruler */
  readonly changeRows: number;

  constructor(view: TableView, changesOnly: boolean, expanded: ReadonlySet<number>) {
    this.view = view;
    const { state } = view.diff;
    const rows = state.length;
    const display: number[] = [];
    let changeRows = 0;
    let r = 0;
    while (r < rows) {
      if (state[r] !== ROW.SAME) {
        display.push(r);
        changeRows++;
        r++;
        continue;
      }
      let end = r;
      while (end < rows && state[end] === ROW.SAME) {
        end++;
      }
      // the run of unchanged rows [r, end): context at the edges that touch a change
      const head = changesOnly && r > 0 ? CONTEXT : 0;
      const tail = changesOnly && end < rows ? CONTEXT : 0;
      const hidden = end - r - head - tail;
      if (!changesOnly || hidden < 2 || expanded.has(r + head)) {
        for (let i = r; i < end; i++) {
          display.push(i);
        }
      } else {
        for (let i = r; i < r + head; i++) {
          display.push(i);
        }
        this.folds.push({ start: r + head, count: hidden });
        display.push(-this.folds.length);
        for (let i = end - tail; i < end; i++) {
          display.push(i);
        }
      }
      r = end;
    }
    this.display = Int32Array.from(display);
    this.totalRows = display.length;
    this.changeRows = changeRows;
  }

  rows(from: number, count: number, columns: readonly number[]): TableRow[] {
    const result: TableRow[] = [];
    const { diff } = this.view;
    for (let i = from; i < Math.min(this.totalRows, from + count); i++) {
      const value = this.display[i] as number;
      if (value < 0) {
        const fold = this.folds[-value - 1] as { start: number; count: number };
        result.push({ kind: 'fold', fold: fold.start, count: fold.count });
        continue;
      }
      const rowA = diff.rowA[value] as number;
      const rowB = diff.rowB[value] as number;
      result.push({
        kind: 'row',
        merged: value,
        state: diff.state[value] as RowState,
        a: rowA >= 0 ? (this.view.a.lines[rowA] ?? rowA + 1) : null,
        b: rowB >= 0 ? (this.view.b.lines[rowB] ?? rowB + 1) : null,
        change: this.view.firstChangeOf(value),
        changedColumns:
          diff.state[value] === ROW.CHANGED
            ? Array.from(diff.cellColumns.subarray(diff.cellStart[value], diff.cellStart[value + 1]))
            : [],
        cells: this.view.cells(value, columns),
      });
    }
    return result;
  }

  /** The display row of a merged row, -1 if it is folded. */
  rowOf(merged: number): number {
    let low = 0;
    let high = this.totalRows - 1;
    // display rows are ordered by merged row (folds by their start)
    while (low <= high) {
      const mid = (low + high) >>> 1;
      const value = this.display[mid] as number;
      const at = value >= 0 ? value : (this.folds[-value - 1]?.start ?? 0);
      if (at === merged && value >= 0) {
        return mid;
      }
      if (at <= merged) {
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return -1;
  }

  /** Change marks per bucket of display rows (`RULER` flags). */
  ruler(buckets: number): Uint8Array {
    const marks = new Uint8Array(buckets);
    if (this.totalRows === 0 || buckets === 0) {
      return marks;
    }
    const { state } = this.view.diff;
    for (let i = 0; i < this.totalRows; i++) {
      const value = this.display[i] as number;
      if (value < 0) {
        continue;
      }
      const flag =
        state[value] === ROW.ADDED
          ? RULER.INSERT
          : state[value] === ROW.REMOVED
            ? RULER.DELETE
            : state[value] === ROW.CHANGED
              ? RULER.REPLACE
              : 0;
      if (flag) {
        const bucket = Math.min(buckets - 1, Math.floor((i / this.totalRows) * buckets));
        marks[bucket] = (marks[bucket] as number) | flag;
      }
    }
    return marks;
  }
}
