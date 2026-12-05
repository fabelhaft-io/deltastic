import { finish, hashString } from '../../model/hash.ts';
import { cellOf, type Table } from '../../model/table.ts';
import type { TaskContext } from '../../model/task.ts';
import { diffSequences } from '../sequence.ts';

/**
 * The table diff (CLAUDE.md, "Table diff"): columns matched by name, rows matched by key column(s) - order doesn't
 * count then - or by position (the sequence diff on row hashes, like lines), changed rows compared cell by cell.
 */

export interface TableDiffOptions {
  /** the columns identifying a row; none: rows are matched by position */
  keyColumns: string[];
  /** columns left out of the comparison (still shown) */
  ignoreColumns: string[];
  /** upper / lower case doesn't count in values */
  ignoreCase: boolean;
  /** leading / trailing whitespace of values doesn't count */
  trimWhitespace: boolean;
}

export const DEFAULT_TABLE_DIFF_OPTIONS: TableDiffOptions = {
  keyColumns: [],
  ignoreColumns: [],
  ignoreCase: false,
  trimWhitespace: false,
};

export type ColumnState = 'same' | 'added' | 'removed';

export interface TableColumn {
  name: string;
  /** index in A / B, -1 if the side doesn't have it */
  a: number;
  b: number;
  state: ColumnState;
  /** left out of the comparison */
  ignored: boolean;
  /** one of the key columns */
  key: boolean;
  /** changed cells */
  changed: number;
}

/** The state of a row in the merged table. */
export const ROW = { SAME: 0, CHANGED: 1, ADDED: 2, REMOVED: 3 } as const;
export type RowState = (typeof ROW)[keyof typeof ROW];

export interface TableStats {
  rowsA: number;
  rowsB: number;
  rowsChanged: number;
  rowsAdded: number;
  rowsRemoved: number;
  cellsChanged: number;
  columnsAdded: number;
  columnsRemoved: number;
}

export interface TableDiff {
  /** A's and B's columns merged: B's order, a column only A has after its neighbour in A */
  columns: TableColumn[];
  /** the merged rows: A's and B's row index (-1: none) and the state, in B's order (removed rows near their place) */
  rowA: Int32Array;
  rowB: Int32Array;
  state: Uint8Array;
  /** per merged row, the merged columns whose cells differ: `cellColumns[cellStart[r] .. cellStart[r + 1])` */
  cellStart: Int32Array;
  cellColumns: Int32Array;
  stats: TableStats;
  /** false if the sequence diff hit its budget: some rows are paired by position although they could align */
  exact: boolean;
  /** the key columns used (empty: by position) */
  keyColumns: string[];
  /** key columns given that one of the sides doesn't have */
  unknownKeys: string[];
  /** rows whose key another row of the same side has already (matched in order) */
  duplicateKeys: { a: number; b: number };
}

const CHECK_EVERY = 4096;

/** Growable Int32 list. */
class IntList {
  private data = new Int32Array(1024);
  length = 0;

  push(value: number): void {
    if (this.length === this.data.length) {
      const grown = new Int32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    this.data[this.length++] = value;
  }

  toArray(): Int32Array {
    return this.data.slice(0, this.length);
  }
}

export function matchColumns(a: Table, b: Table, options: TableDiffOptions): TableColumn[] {
  const indexA = new Map(a.columns.map((name, i) => [name, i]));
  const inB = new Set(b.columns);
  const ignored = new Set(options.ignoreColumns);
  const keys = new Set(options.keyColumns);
  const column = (name: string, ia: number, ib: number): TableColumn => ({
    name,
    a: ia,
    b: ib,
    state: ia < 0 ? 'added' : ib < 0 ? 'removed' : 'same',
    // an ignored column doesn't count, also not as added or removed
    ignored: ignored.has(name),
    key: keys.has(name) && ia >= 0 && ib >= 0,
    changed: 0,
  });
  // A's columns that B doesn't have, after the column before them in A (-1: at the start)
  const removedAfter = new Map<string | null, string[]>();
  let previous: string | null = null;
  for (const name of a.columns) {
    if (inB.has(name)) {
      previous = name;
    } else {
      const list = removedAfter.get(previous) ?? [];
      list.push(name);
      removedAfter.set(previous, list);
    }
  }
  const columns: TableColumn[] = [];
  const pushRemoved = (after: string | null) => {
    for (const name of removedAfter.get(after) ?? []) {
      columns.push(column(name, indexA.get(name) ?? -1, -1));
    }
  };
  pushRemoved(null);
  b.columns.forEach((name, ib) => {
    columns.push(column(name, indexA.get(name) ?? -1, ib));
    pushRemoved(name);
  });
  return columns;
}

/** Applies `trimWhitespace` / `ignoreCase` to a value. */
export function normalizer(options: TableDiffOptions): (value: string) => string {
  const { trimWhitespace, ignoreCase } = options;
  if (!trimWhitespace && !ignoreCase) {
    return (value) => value;
  }
  return (value) => {
    const trimmed = trimWhitespace ? value.trim() : value;
    return ignoreCase ? trimmed.toLowerCase() : trimmed;
  };
}

export async function diffTables(a: Table, b: Table, options: TableDiffOptions, ctx: TaskContext): Promise<TableDiff> {
  const columns = matchColumns(a, b, options);
  const normalize = normalizer(options);
  // the merged columns compared cell by cell: on both sides, not ignored
  const compared = columns.flatMap((column, index) => (column.state === 'same' && !column.ignored ? [index] : []));
  const reach = comparedReach(columns, compared);
  const keyColumns = options.keyColumns.filter((name) => columns.some((column) => column.key && column.name === name));
  const unknownKeys = options.keyColumns.filter((name) => !keyColumns.includes(name));

  const rowA = new IntList();
  const rowB = new IntList();
  const state: number[] = [];
  const cellStart = new IntList();
  const cellColumns = new IntList();
  const stats: TableStats = {
    rowsA: a.rows.length,
    rowsB: b.rows.length,
    rowsChanged: 0,
    rowsAdded: 0,
    rowsRemoved: 0,
    cellsChanged: 0,
    columnsAdded: columns.filter((column) => column.state === 'added' && !column.ignored).length,
    columnsRemoved: columns.filter((column) => column.state === 'removed' && !column.ignored).length,
  };

  const emit = (ia: number, ib: number) => {
    cellStart.push(cellColumns.length);
    rowA.push(ia);
    rowB.push(ib);
    if (ia < 0) {
      state.push(ROW.ADDED);
      stats.rowsAdded++;
      return;
    }
    if (ib < 0) {
      state.push(ROW.REMOVED);
      stats.rowsRemoved++;
      return;
    }
    const x = a.rows[ia];
    const y = b.rows[ib];
    const lengthA = x?.length ?? 0;
    const lengthB = y?.length ?? 0;
    let changed = 0;
    for (let k = 0; k < compared.length; k++) {
      if ((reach.a[k] as number) >= lengthA && (reach.b[k] as number) >= lengthB) {
        // the remaining columns lie past the end of both rows: empty on both sides
        break;
      }
      const index = compared[k] as number;
      const column = columns[index] as TableColumn;
      if (normalize(cellOf(x, column.a)) !== normalize(cellOf(y, column.b))) {
        cellColumns.push(index);
        column.changed++;
        changed++;
      }
    }
    state.push(changed > 0 ? ROW.CHANGED : ROW.SAME);
    if (changed > 0) {
      stats.rowsChanged++;
      stats.cellsChanged += changed;
    }
  };

  let exact = true;
  const duplicateKeys = { a: 0, b: 0 };
  if (keyColumns.length > 0) {
    const keyIndices = keyColumns.map((name) => columns.findIndex((column) => column.name === name));
    const keyOf = (row: readonly string[] | undefined, side: 'a' | 'b') =>
      keyIndices.map((index) => normalize(cellOf(row, (columns[index] as TableColumn)[side]))).join('\u0000');
    await matchByKey(a, b, keyOf, emit, duplicateKeys, ctx);
  } else {
    exact = await matchByPosition(a, b, columns, compared, reach, normalize, emit, ctx);
  }
  cellStart.push(cellColumns.length);

  return {
    columns,
    rowA: rowA.toArray(),
    rowB: rowB.toArray(),
    state: Uint8Array.from(state),
    cellStart: cellStart.toArray(),
    cellColumns: cellColumns.toArray(),
    stats,
    exact,
    keyColumns,
    unknownKeys,
    duplicateKeys,
  };
}

/**
 * Per position in `compared`: the smallest index in A / B of this and all later compared columns. Once a row is
 * shorter than that, the remaining columns are empty on that side - so a single value far right (which makes the
 * table thousands of columns wide) doesn't make every row cost thousands of comparisons.
 */
interface ComparedReach {
  a: Int32Array;
  b: Int32Array;
}

function comparedReach(columns: TableColumn[], compared: number[]): ComparedReach {
  const a = new Int32Array(compared.length);
  const b = new Int32Array(compared.length);
  let minA = 0x7fffffff;
  let minB = 0x7fffffff;
  for (let k = compared.length - 1; k >= 0; k--) {
    const column = columns[compared[k] as number] as TableColumn;
    minA = Math.min(minA, column.a);
    minB = Math.min(minB, column.b);
    a[k] = minA;
    b[k] = minB;
  }
  return { a, b };
}

/**
 * A row's hash over the compared columns (normalized). Empty cells don't count (each value is hashed with its
 * column), so the cells past the end of the row aren't visited.
 */
function rowHash(
  row: readonly string[] | undefined,
  side: 'a' | 'b',
  columns: TableColumn[],
  compared: number[],
  reach: Int32Array,
  normalize: (value: string) => string,
): number {
  let h1 = 0x2545f491;
  let h2 = 0x6c078965;
  const length = row?.length ?? 0;
  for (let k = 0; k < compared.length && (reach[k] as number) < length; k++) {
    const index = compared[k] as number;
    const value = normalize(cellOf(row, (columns[index] as TableColumn)[side]));
    if (value === '') {
      continue;
    }
    const [x, y] = hashString(value, index);
    h1 = Math.imul(h1 ^ x, 0x01000193) + 0x9e3779b9;
    h2 = Math.imul(h2 ^ y, 0x5bd1e995) ^ (h2 >>> 13);
  }
  return finish(h1, h2);
}

/** Order counts: rows are aligned by their hashes like lines; rows inside a replaced block are paired in order. */
async function matchByPosition(
  a: Table,
  b: Table,
  columns: TableColumn[],
  compared: number[],
  reach: ComparedReach,
  normalize: (value: string) => string,
  emit: (ia: number, ib: number) => void,
  ctx: TaskContext,
): Promise<boolean> {
  const ids = new Map<number, number>();
  const intern = (hash: number) => {
    let id = ids.get(hash);
    if (id === undefined) {
      id = ids.size;
      ids.set(hash, id);
    }
    return id;
  };
  const idsA = new Int32Array(a.rows.length);
  const idsB = new Int32Array(b.rows.length);
  for (let i = 0; i < a.rows.length; i++) {
    idsA[i] = intern(rowHash(a.rows[i], 'a', columns, compared, reach.a, normalize));
    if (i % CHECK_EVERY === 0) {
      await ctx.checkpoint();
    }
  }
  for (let i = 0; i < b.rows.length; i++) {
    idsB[i] = intern(rowHash(b.rows[i], 'b', columns, compared, reach.b, normalize));
    if (i % CHECK_EVERY === 0) {
      await ctx.checkpoint();
    }
  }
  const { blocks, exact } = await diffSequences(idsA, idsB, ctx, { phase: 'compare' });
  let done = 0;
  for (const block of blocks) {
    if (block.kind === 'equal') {
      for (let i = 0; i < block.aEnd - block.aStart; i++) {
        emit(block.aStart + i, block.bStart + i);
      }
    } else {
      const lengthA = block.aEnd - block.aStart;
      const lengthB = block.bEnd - block.bStart;
      const paired = Math.min(lengthA, lengthB);
      for (let i = 0; i < paired; i++) {
        emit(block.aStart + i, block.bStart + i);
      }
      for (let i = paired; i < lengthA; i++) {
        emit(block.aStart + i, -1);
      }
      for (let i = paired; i < lengthB; i++) {
        emit(-1, block.bStart + i);
      }
    }
    done += block.aEnd - block.aStart + block.bEnd - block.bStart;
    if (done >= CHECK_EVERY) {
      done = 0;
      await ctx.checkpoint();
    }
  }
  return exact;
}

/**
 * Rows with the same key are paired (the n-th with the n-th, if a key repeats); order doesn't count. The merged
 * rows follow B; a row only A has comes after the row its predecessor in A was paired with.
 */
async function matchByKey(
  a: Table,
  b: Table,
  keyOf: (row: readonly string[] | undefined, side: 'a' | 'b') => string,
  emit: (ia: number, ib: number) => void,
  duplicates: { a: number; b: number },
  ctx: TaskContext,
): Promise<void> {
  // per key: A's rows (in order) and how many are taken
  const byKey = new Map<string, { rows: number[]; next: number }>();
  for (let i = 0; i < a.rows.length; i++) {
    const key = keyOf(a.rows[i], 'a');
    const entry = byKey.get(key);
    if (entry) {
      entry.rows.push(i);
      duplicates.a++;
    } else {
      byKey.set(key, { rows: [i], next: 0 });
    }
    if (i % CHECK_EVERY === 0) {
      await ctx.checkpoint();
    }
  }
  const partnerOfB = new Int32Array(b.rows.length).fill(-1);
  const partnerOfA = new Int32Array(a.rows.length).fill(-1);
  const seenB = new Set<string>();
  for (let j = 0; j < b.rows.length; j++) {
    const key = keyOf(b.rows[j], 'b');
    if (seenB.has(key)) {
      duplicates.b++;
    } else {
      seenB.add(key);
    }
    const entry = byKey.get(key);
    if (entry && entry.next < entry.rows.length) {
      const i = entry.rows[entry.next++] as number;
      partnerOfB[j] = i;
      partnerOfA[i] = j;
    }
    if (j % CHECK_EVERY === 0) {
      await ctx.checkpoint();
    }
  }
  // removed rows, by the B row they follow (-1: before all)
  const removedAfter = new Map<number, number[]>();
  let anchor = -1;
  for (let i = 0; i < a.rows.length; i++) {
    const partner = partnerOfA[i] as number;
    if (partner >= 0) {
      anchor = partner;
    } else {
      const list = removedAfter.get(anchor) ?? [];
      list.push(i);
      removedAfter.set(anchor, list);
    }
  }
  const emitRemoved = (after: number) => {
    for (const i of removedAfter.get(after) ?? []) {
      emit(i, -1);
    }
  };
  emitRemoved(-1);
  for (let j = 0; j < b.rows.length; j++) {
    emit(partnerOfB[j] as number, j);
    emitRemoved(j);
    if (j % CHECK_EVERY === 0) {
      await ctx.checkpoint();
    }
  }
}
